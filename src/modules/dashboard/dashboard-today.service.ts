import { Injectable, Logger, Optional } from '@nestjs/common';
import { FeeLateService } from '../fees/fee-late.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { School, SchoolDocument } from '../../database/schemas/school.schema';

/**
 * Everything the home dashboard needs in one call, ordered by the question it answers:
 *   1. what needs me today (attention)   2. how today is going (attendance, fees, next 7 days)
 *   3. how things are trending, how big the school is, what changed recently.
 * Each block is only filled when the person may see it (their permissions), and teachers
 * get their own classes instead of the whole school.
 */

/** How far the charts look; the dashboard tiles let people choose. */
export const RANGES = { upcomingDays: [7, 14, 30], attendanceDays: [7, 14, 30, 90], feeMonths: [3, 6, 12] } as const;
export type TodayPart = 'upcoming' | 'attendanceTrend' | 'feeTrend';
export interface TodayOptions { upcomingDays?: number; attendanceDays?: number; feeMonths?: number; only?: TodayPart }
const pick = (v: any, allowed: readonly number[], def: number) => (allowed.includes(Number(v)) ? Number(v) : def);

export interface TodayUser {
  role?: string;
  permissions?: string[];
  schoolCode?: string;
  school?: string;
  profile?: string | null;
  profileModel?: string | null;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DEFAULT_WORKING = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** before this local time a class that has not marked attendance is not "late" yet */
export const ATTENDANCE_CUTOFF = '10:00';
const NOT_ACTIVITY = ['login', 'logout', 'password_change', 'password_reset', 'export'];
const oid = (v: any) => (v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null);
const id = (v: any) => (v ? String(v) : '');
const nameOf = (p: any) => (p ? `${p.firstName || ''} ${p.lastName || ''}`.trim() : '');
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** the school's own calendar date and clock, whatever time zone the server runs in */
export function schoolClock(tz: string, now = new Date()) {
  let parts: Record<string, string> = {};
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(now).map(p => [p.type, p.value]),
    );
  } catch {
    return schoolClock('UTC', now);
  }
  const y = +parts['year'], m = +parts['month'], d = +parts['day'];
  // one school day = its calendar date at 00:00 UTC (see common/utils/school-day)
  const dayStart = new Date(Date.UTC(y, m - 1, d));
  const weekday = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return { y, m, d, dayStart, weekday, time: `${parts['hour']}:${parts['minute']}`, iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}

@Injectable()
export class DashboardTodayService {
  private readonly logger = new Logger(DashboardTodayService.name);

  constructor(
    private readonly tenants: TenantDatabaseService,
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
    @Optional() private readonly lateFees?: FeeLateService,
  ) {}

  async getToday(user: TodayUser, now = new Date(), opts: TodayOptions = {}) {
    const range = {
      upcomingDays: pick(opts.upcomingDays, RANGES.upcomingDays, 7),
      attendanceDays: pick(opts.attendanceDays, RANGES.attendanceDays, 14),
      feeMonths: pick(opts.feeMonths, RANGES.feeMonths, 6),
    };
    const only = (['upcoming', 'attendanceTrend', 'feeTrend'] as const).find(x => x === opts.only);
    /** with `only`, just that chart is worked out (changing a chart's range reloads only that chart) */
    const want = (part: string) => !only || only === part;
    const code = user.schoolCode;
    if (!code) return { success: true, data: { scope: 'none' } };
    const perms = new Set(user.permissions || []);
    const can = (...p: string[]) => p.some(x => perms.has(x));
    const M = async <T = any>(n: string) => this.tenants.getTenantModel<T>(code, n) as Promise<Model<any>>;
    const [Student, Teacher, Class, Attendance, Fee, SchoolEvent, Exam, AuditLog, AcademicYear, CTA, Timetable, FeeStructure, Subject, User] =
      await Promise.all(['Student', 'Teacher', 'Class', 'Attendance', 'Fee', 'SchoolEvent', 'Exam', 'AuditLog', 'AcademicYear', 'ClassTeacherAssignment', 'Timetable', 'FeeStructure', 'Subject', 'User'].map(n => M(n)));

    // ── the school's day ──
    const school: any = await this.schoolModel.findOne({ code: new RegExp(`^${code.replace(/[^\w-]/g, '')}$`, 'i') }).select('settings name').lean()
      .catch(() => null);
    const tz = school?.settings?.timezone || 'Asia/Kolkata';
    const clock = schoolClock(tz, now);
    const dayEnd = new Date(clock.dayStart.getTime() + 86_400_000);
    const working = ((school?.settings?.workingDays || []) as string[]).map(s => String(s).toLowerCase()).filter(Boolean);
    const workingDays = working.length ? working : DEFAULT_WORKING;

    const year: any = (await AcademicYear.findOne({ isCurrent: true }).select('name holidays startDate endDate').lean())
      || (await AcademicYear.findOne({ isActive: true }).sort({ startDate: -1 }).select('name holidays startDate endDate').lean());
    const yearId = year?._id;

    const holidayEvent: any = await SchoolEvent.findOne({
      isActive: { $ne: false },
      $or: [{ type: 'holiday' }, { isHoliday: true }],
      startDate: { $lt: dayEnd },
      $and: [{ $or: [{ endDate: { $gte: clock.dayStart } }, { endDate: null, startDate: { $gte: clock.dayStart } }] }],
    }).select('title').lean();
    const yearHoliday = (year?.holidays || []).find((h: any) => h?.date && new Date(h.date) >= clock.dayStart && new Date(h.date) < dayEnd);
    const holidayName = holidayEvent?.title || yearHoliday?.name || '';
    const schoolDay = !holidayName && workingDays.includes(clock.weekday);
    const afterCutoff = clock.time >= ATTENDANCE_CUTOFF;

    const today = {
      date: clock.iso, weekday: clock.weekday, time: clock.time, timezone: tz,
      schoolDay, reason: holidayName ? 'holiday' : schoolDay ? null : 'weekend', holidayName: holidayName || null,
      cutoff: ATTENDANCE_CUTOFF, afterCutoff,
    };

    // ── whose view: a teacher sees their own classes ──
    const teacherView = ['teacher', 'class_teacher'].includes(String(user.role)) || (user.profileModel === 'Teacher' && !can('teacher:view'));
    const meId = user.profileModel === 'Teacher' ? oid(user.profile) : null;
    const scope: 'school' | 'mine' = teacherView ? 'mine' : 'school';

    // sections that should take attendance: the same register the attendance screen builds
    // (active students in their current class and section; students not moved into this year yet are left out)
    const rosterFilter: any = { status: 'active', currentClass: { $ne: null } };
    if (yearId) rosterFilter.$or = [{ currentAcademicYear: yearId }, { currentAcademicYear: null }, { currentAcademicYear: { $exists: false } }];
    const sectionCounts: { _id: { class: Types.ObjectId; section: string }; n: number }[] =
      await Student.aggregate([{ $match: rosterFilter }, { $group: { _id: { class: '$currentClass', section: { $ifNull: ['$currentSection', ''] } }, n: { $sum: 1 } } }]);
    const classes: any[] = await Class.find({}).select('name grade sections isActive').lean();
    const classById = new Map(classes.map(c => [id(c._id), c]));
    const key = (c: any, s: string) => `${id(c)}|${s || ''}`;

    // class teachers: this year's assignments first, then the teacher written on the class's section
    const assignments: any[] = await CTA.find({ isActive: { $ne: false }, isClassTeacher: { $ne: false }, ...(yearId ? { academicYear: yearId } : {}) })
      .select('teacher class section').lean();
    const teacherOf = new Map<string, string>();
    for (const c of classes) for (const s of c.sections || []) if (s?.classTeacher) teacherOf.set(key(c._id, s.name), id(s.classTeacher));
    for (const a of assignments) teacherOf.set(key(a.class, a.section || ''), id(a.teacher));

    let sections = sectionCounts
      .filter(s => classById.get(id(s._id.class))?.isActive !== false)
      .map(s => ({ classId: id(s._id.class), section: s._id.section || '', students: s.n, teacherId: teacherOf.get(key(s._id.class, s._id.section)) || '' }));

    // my classes (teacher view): class-teacher sections + classes I teach in the timetable
    let myTimetables: any[] = [];
    if (scope === 'mine') {
      const mine = new Set(sections.filter(s => meId && s.teacherId === id(meId)).map(s => key(s.classId, s.section)));
      sections = sections.filter(s => mine.has(key(s.classId, s.section)));
      if (meId) myTimetables = await Timetable.find({ isActive: { $ne: false }, 'schedule.teacher': meId, ...(yearId ? { academicYear: yearId } : {}) })
        .select('class section schedule').lean();
    }
    const myClassIds = new Set<string>([...sections.map(s => s.classId), ...myTimetables.map(t => id(t.class))]);

    const data: any = { scope, today, academicYear: year ? { id: id(year._id), name: year.name } : null };
    const tasks: Promise<any>[] = [];

    // ── 1. attendance today ──
    const canAttendance = can('attendance:view', 'attendance:create');
    if (canAttendance && want('attendance')) tasks.push((async () => {
      const docs: any[] = await Attendance.find({ date: { $gte: clock.dayStart, $lt: dayEnd } })
        .select('class section period subject records.status createdAt').lean();
      // per section: the whole-day register, or the first period's register for schools that mark by period
      const best = new Map<string, any>();
      for (const d of docs) {
        const k = key(d.class, d.section);
        const cur = best.get(k);
        const rank = (x: any) => (x.period == null && !x.subject ? -1 : Number(x.period ?? 99));
        if (!cur || rank(d) < rank(cur)) best.set(k, d);
      }
      const t = { present: 0, absent: 0, late: 0, halfDay: 0, leave: 0, excused: 0, records: 0 };
      let marked = 0;
      const unmarked: any[] = [];
      for (const s of sections) {
        const d = best.get(key(s.classId, s.section));
        if (d) {
          marked++;
          for (const r of d.records || []) {
            t.records++;
            const st = String(r.status);
            if (st === 'present') t.present++; else if (st === 'absent') t.absent++; else if (st === 'late') t.late++;
            else if (st === 'half_day') t.halfDay++; else if (st === 'leave') t.leave++; else if (st === 'excused') t.excused++;
          }
        } else unmarked.push(s);
      }
      // the percentage counts present, late and half day as attended; leave and excused are not counted against
      const counted = t.records - t.leave - t.excused;
      data.attendance = {
        sections: sections.length, marked, notMarked: unmarked.length,
        present: t.present + t.late + t.halfDay, absent: t.absent, late: t.late, leave: t.leave + t.excused,
        percent: pct(t.present + t.late + t.halfDay, counted),
      };
      // only a problem on a school day, after the cut-off time
      const counting = schoolDay && afterCutoff;
      const teacherIds = [...new Set(unmarked.map(s => s.teacherId).filter(Boolean))];
      const teachers: any[] = teacherIds.length ? await Teacher.find({ _id: { $in: teacherIds.map(oid) } }).select('firstName lastName user').lean() : [];
      const linked = teacherIds.length ? await User.find({ profile: { $in: teacherIds.map(oid) }, isActive: { $ne: false } }).select('profile').lean() : [];
      const withLogin = new Set([...teachers.filter(x => x.user).map(x => id(x._id)), ...linked.map((u: any) => id(u.profile))]);
      const tById = new Map(teachers.map(x => [id(x._id), x]));
      data.attentionUnmarked = {
        counting,
        count: counting ? unmarked.length : 0,
        total: sections.length,
        classes: unmarked
          .map(s => {
            const c = classById.get(s.classId);
            return {
              classId: s.classId, className: c?.name || 'Class', grade: c?.grade ?? 0, section: s.section, students: s.students,
              teacherId: s.teacherId || null, teacherName: nameOf(tById.get(s.teacherId)) || null, teacherHasLogin: withLogin.has(s.teacherId),
            };
          })
          .sort((a, b) => a.grade - b.grade || a.className.localeCompare(b.className) || a.section.localeCompare(b.section))
          .slice(0, 50),
      };
    })());

    // ── 2. admissions waiting ──
    if (can('student:approve') && want('admissions')) tasks.push((async () => {
      const f: any = { status: 'pending_approval' };
      if (scope === 'mine') f.currentClass = { $in: [...myClassIds].map(oid) };
      const students = await Student.countDocuments(f);
      data.attentionAdmissions = { ...(data.attentionAdmissions || {}), students };
    })());
    if (can('teacher:approve') && scope === 'school' && want('admissions')) tasks.push((async () => {
      const teachers = await Teacher.countDocuments({ status: 'pending_approval' });
      data.attentionAdmissions = { ...(data.attentionAdmissions || {}), teachers };
    })());

    // ── 3. fees: this month, overdue, the last six months ──
    if (can('fee:view') && scope === 'school' && (want('fees') || want('feeTrend'))) tasks.push((async () => {
      // late fees from the school's plans are added first, so the numbers include them
      await this.lateFees?.applyLateFees(code).catch(() => 0);
      const monthStart = new Date(clock.y, clock.m - 1, 1), monthEnd = new Date(clock.y, clock.m, 1);
      const N = range.feeMonths;
      const sixAgo = new Date(clock.y, clock.m - Math.max(N, 2), 1);
      const NET = { $ifNull: ['$netAmount', { $ifNull: ['$totalAmount', 0] }] };
      const BAL = { $cond: [{ $eq: ['$status', 'waived'] }, 0, { $max: [0, { $ifNull: ['$balanceAmount', { $subtract: [NET, { $ifNull: ['$paidAmount', 0] }] }] }] }] };
      const PAY = {
        $cond: [{ $gt: [{ $size: { $ifNull: ['$payments', []] } }, 0] }, '$payments',
          { $cond: [{ $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] }, [{ amount: '$paidAmount', date: { $ifNull: ['$markedPaidAt', '$updatedAt'] } }], []] }],
      };
      const [agg] = await Fee.aggregate([
        { $project: { netAmount: 1, totalAmount: 1, paidAmount: 1, balanceAmount: 1, status: 1, dueDate: 1, student: 1, markedPaidAt: 1, updatedAt: 1, 'payments.amount': 1, 'payments.date': 1 } },
        { $facet: {
          count: [{ $count: 'n' }],
          month: [{ $match: { dueDate: { $gte: monthStart, $lt: monthEnd }, status: { $ne: 'waived' } } }, { $group: { _id: null, billed: { $sum: NET }, outstanding: { $sum: BAL } } }],
          overdue: [{ $match: { dueDate: { $lt: clock.dayStart }, status: { $nin: ['paid', 'waived'] } } }, { $project: { student: 1, bal: BAL } }, { $match: { bal: { $gt: 0 } } },
            { $group: { _id: null, amount: { $sum: '$bal' }, students: { $addToSet: '$student' } } }],
          outstanding: [{ $group: { _id: null, amount: { $sum: BAL } } }],
          received: [{ $project: { ev: PAY } }, { $unwind: '$ev' }, { $match: { 'ev.date': { $gte: sixAgo, $lt: monthEnd } } },
            { $group: { _id: { y: { $year: '$ev.date' }, m: { $month: '$ev.date' } }, amount: { $sum: { $ifNull: ['$ev.amount', 0] } }, payments: { $sum: 1 } } }],
        } },
      ]);
      const bills = agg?.count?.[0]?.n || 0;
      const structures = bills ? 1 : await FeeStructure.countDocuments({});
      const month = agg?.month?.[0] || { billed: 0, outstanding: 0 };
      const overdue = agg?.overdue?.[0] || { amount: 0, students: [] };
      const byMonth = new Map<string, any>((agg?.received || []).map((r: any) => [`${r._id.y}-${String(r._id.m).padStart(2, '0')}`, r]));
      const monthKey = (back: number) => { const d = new Date(clock.y, clock.m - 1 - back, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
      const months: { month: string; amount: number; payments: number }[] = [];
      for (let i = N - 1; i >= 0; i--) {
        const k = monthKey(i), r = byMonth.get(k);
        months.push({ month: k, amount: r?.amount || 0, payments: r?.payments || 0 });
      }
      data.fees = {
        setUp: bills > 0, hasStructures: structures > 0,
        monthBilled: month.billed, monthCollected: Math.max(0, month.billed - month.outstanding), monthPercent: pct(month.billed - month.outstanding, month.billed),
        receivedThisMonth: byMonth.get(monthKey(0))?.amount || 0, receivedLastMonth: byMonth.get(monthKey(1))?.amount || 0,
        outstanding: agg?.outstanding?.[0]?.amount || 0,
      };
      data.attentionFees = { students: (overdue.students || []).length, amount: overdue.amount || 0 };
      data.feeTrend = months;
    })());

    // ── 4. next 7 days: events, exams, holidays ──
    const canEvents = can('event:view'), canExams = can('exam:view');
    if ((canEvents || canExams) && want('upcoming')) tasks.push((async () => {
      const until = new Date(clock.dayStart.getTime() + (range.upcomingDays + 1) * 86_400_000);
      const items: any[] = [];
      if (canEvents) {
        const evs: any[] = await SchoolEvent.find({
          isActive: { $ne: false }, status: { $nin: ['cancelled', 'completed'] }, startDate: { $lt: until },
          $or: [{ endDate: { $gte: clock.dayStart } }, { endDate: null, startDate: { $gte: clock.dayStart } }],
        }).select('title type startDate endDate startTime venue isHoliday targetClasses').sort({ startDate: 1 }).limit(20).lean();
        for (const e of evs) {
          if (scope === 'mine' && (e.targetClasses || []).length && !(e.targetClasses || []).some((c: any) => myClassIds.has(id(c)))) continue;
          items.push({ kind: e.type === 'holiday' || e.isHoliday ? 'holiday' : 'event', id: id(e._id), title: e.title, start: e.startDate, end: e.endDate || null, time: e.startTime || null, place: e.venue || null });
        }
        for (const h of year?.holidays || []) {
          const d = h?.date ? new Date(h.date) : null;
          if (d && d >= clock.dayStart && d < until && !items.some(i => i.kind === 'holiday' && new Date(i.start).toDateString() === d.toDateString()))
            items.push({ kind: 'holiday', id: `h-${d.getTime()}`, title: h.name || 'Holiday', start: d, end: null, time: null, place: null });
        }
      }
      if (canExams) {
        const ex: any[] = await Exam.find({
          startDate: { $lt: until }, $or: [{ endDate: { $gte: clock.dayStart } }, { endDate: null, startDate: { $gte: clock.dayStart } }],
          status: { $nin: ['cancelled', 'completed'] },
        }).select('name startDate endDate classes').sort({ startDate: 1 }).limit(20).lean();
        for (const e of ex) {
          if (scope === 'mine' && !(e.classes || []).some((c: any) => myClassIds.has(id(c)))) continue;
          const names = (e.classes || []).map((c: any) => classById.get(id(c))?.name).filter(Boolean);
          items.push({ kind: 'exam', id: id(e._id), title: e.name, start: e.startDate, end: e.endDate || null, time: null, place: names.length > 3 ? `${names.length} classes` : names.join(', ') || null });
        }
      }
      items.sort((a, b) => +new Date(a.start) - +new Date(b.start));
      data.upcoming = items.slice(0, range.upcomingDays <= 7 ? 8 : range.upcomingDays <= 14 ? 14 : 30);
    })());

    // ── 5. attendance trend: each school day in the chosen range (weeks for 3 months) ──
    if (canAttendance && want('attendanceTrend')) tasks.push((async () => {
      const from = new Date(clock.dayStart.getTime() - (range.attendanceDays - 1) * 86_400_000);
      const match: any = { date: { $gte: from, $lt: dayEnd }, $or: [{ period: null }, { period: { $exists: false } }] };
      if (scope === 'mine') match.class = { $in: [...new Set(sections.map(s => s.classId))].map(oid) };
      const rows: any[] = await Attendance.aggregate([
        { $match: match }, { $unwind: '$records' },
        { $group: { _id: '$date', all: { $sum: 1 }, registers: { $addToSet: '$_id' },
          present: { $sum: { $cond: [{ $in: ['$records.status', ['present', 'half_day']] }, 1, 0] } },
          late: { $sum: { $cond: [{ $eq: ['$records.status', 'late'] }, 1, 0] } },
          absent: { $sum: { $cond: [{ $eq: ['$records.status', 'absent'] }, 1, 0] } },
          off: { $sum: { $cond: [{ $in: ['$records.status', ['leave', 'excused']] }, 1, 0] } } } },
        { $sort: { _id: 1 } },
      ]);
      // a week groups Monday to Sunday when the range is long
      const byWeek = range.attendanceDays > 31;
      const groups = new Map<string, any>();
      for (const r of rows) {
        const d = new Date(r._id);
        const start = byWeek ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))) : d;
        const k = String(start.getTime());
        const g = groups.get(k) || { date: start, days: 0, all: 0, present: 0, late: 0, absent: 0, off: 0, registers: 0 };
        g.days++; g.all += r.all; g.present += r.present; g.late += r.late; g.absent += r.absent; g.off += r.off; g.registers += r.registers.length;
        groups.set(k, g);
      }
      data.attendanceTrend = [...groups.values()].map(g => ({
        date: g.date, days: g.days, percent: pct(g.present + g.late, g.all - g.off),
        present: g.present, late: g.late, absent: g.absent, leave: g.off, students: g.all, registers: g.registers,
      }));
      data.attendanceBy = byWeek ? 'week' : 'day';
    })());

    // ── 6. the school in numbers, and the getting-started list ──
    if (can('student:view', 'teacher:view') && scope === 'school' && want('school')) tasks.push((async () => {
      const [students, teachers, classCount, years, timetables, subjects] = await Promise.all([
        Student.countDocuments({ status: 'active' }), Teacher.countDocuments({ status: 'active' }),
        Class.countDocuments({ isActive: { $ne: false } }), AcademicYear.countDocuments({}),
        Timetable.countDocuments({ isActive: { $ne: false } }), Subject.countDocuments({}),
      ]);
      data.school = { students, teachers, classes: classCount, sections: sectionCounts.length };
      if (can('class:create', 'student:create')) {
        const feesDone = data.fees ? data.fees.hasStructures || data.fees.setUp : (await FeeStructure.countDocuments({})) > 0;
        data.setup = [
          { key: 'year', done: years > 0 && !!year, route: '/academic-years' },
          { key: 'classes', done: classCount > 0, route: '/classes' },
          { key: 'subjects', done: subjects > 0, route: '/subjects' },
          { key: 'teachers', done: teachers > 0, route: '/teachers' },
          { key: 'students', done: students > 0, route: '/students' },
          { key: 'timetable', done: timetables > 0, route: '/timetable' },
          { key: 'fees', done: feesDone, route: '/fees' },
        ];
      }
    })());

    // ── 7. my day (teachers): today's periods ──
    if (scope === 'mine' && want('myDay')) tasks.push((async () => {
      const periods: any[] = [];
      const subIds = new Set<string>();
      for (const t of myTimetables) for (const p of t.schedule || []) {
        if (String(p.day).toLowerCase() !== clock.weekday || id(p.teacher) !== id(meId)) continue;
        if (p.subject) subIds.add(id(p.subject));
        periods.push({ period: p.periodNumber, start: p.startTime || null, end: p.endTime || null, subjectId: id(p.subject), classId: id(t.class), section: t.section || '', room: p.room || null });
      }
      const subs: any[] = subIds.size ? await Subject.find({ _id: { $in: [...subIds].map(oid) } }).select('name').lean() : [];
      const subName = new Map(subs.map(s => [id(s._id), s.name]));
      periods.sort((a, b) => String(a.start || a.period).localeCompare(String(b.start || b.period)) || a.period - b.period);
      data.myDay = {
        isTeacher: !!meId, schoolDay,
        periods: schoolDay ? periods.map(p => ({ ...p, subject: subName.get(p.subjectId) || null, className: classById.get(p.classId)?.name || 'Class' })) : [],
        classes: sections.map(s => ({ classId: s.classId, className: classById.get(s.classId)?.name || 'Class', section: s.section, students: s.students })),
      };
    })());

    // ── 8. recent changes (no sign-ins) ──
    if (can('activity-log:view') && want('recent')) tasks.push((async () => {
      const logs: any[] = await AuditLog.find({ action: { $nin: NOT_ACTIVITY } }).sort({ createdAt: -1 }).limit(6)
        .populate('user', 'firstName lastName').select('action resource description createdAt user').lean();
      data.recent = logs.map(l => ({ id: id(l._id), action: l.action, resource: l.resource, text: l.description || `${l.resource} ${l.action}`, at: l.createdAt, by: nameOf(l.user) || null }));
    })());

    const results = await Promise.allSettled(tasks);
    results.forEach(r => { if (r.status === 'rejected') this.logger.error(`dashboard today: ${r.reason?.stack || r.reason}`); });

    // collect the "needs attention" list
    const attention: any = {};
    if (data.attentionAdmissions) attention.admissions = { students: data.attentionAdmissions.students ?? null, teachers: data.attentionAdmissions.teachers ?? null };
    if (data.attentionUnmarked) attention.unmarked = data.attentionUnmarked;
    if (data.attentionFees) attention.overdueFees = data.attentionFees;
    delete data.attentionAdmissions; delete data.attentionUnmarked; delete data.attentionFees;
    data.attention = attention;
    if (data.attendanceTrend || data.feeTrend) data.trends = { attendance: data.attendanceTrend || null, attendanceBy: data.attendanceBy || 'day', fees: data.feeTrend || null };
    delete data.attendanceTrend; delete data.feeTrend; delete data.attendanceBy;
    data.range = range;
    if (only) {
      // just the chart that was asked for
      return { success: true, data: { only, range, today: data.today, ...(only === 'upcoming' ? { upcoming: data.upcoming ?? null } : { trends: data.trends ?? null }) } };
    }
    return { success: true, data };
  }
}
