import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { analyseStudent, AttendanceCounts, ExamInfo, SubjectInfo } from './student-insights';
import { analyseTeacher, SubjectMark, TeachingSlot } from './teacher-insights';
import { studentYears, teacherYears, YearInfo } from './yearly';

const DEFAULT_PASS = 40;

/** Loads the school's data and hands it to the pure analysis functions. */
@Injectable()
export class InsightsService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private m<T = any>(code: string, name: string): Promise<Model<T>> {
    if (!code) throw new BadRequestException('This is only available inside a school.');
    return this.tenants.getTenantModel<T>(code, name);
  }
  private oid(id: string, what: string) {
    if (!id || !Types.ObjectId.isValid(id)) throw new BadRequestException(`Invalid ${what} ID`);
    return new Types.ObjectId(id);
  }
  private async passMark(code: string): Promise<number> {
    const Settings = await this.m(code, 'Settings').catch(() => null);
    const s: any = Settings ? await Settings.findOne({}).select('examSettings').lean() : null;
    const p = Number(s?.examSettings?.passPercentage);
    return Number.isFinite(p) && p > 0 && p < 100 ? p : DEFAULT_PASS;
  }
  private async examInfos(code: string, ids: any[]): Promise<ExamInfo[]> {
    const [Exam, Year] = await Promise.all([this.m(code, 'Exam'), this.m(code, 'AcademicYear')]);
    const exams: any[] = await Exam.find({ _id: { $in: ids } }).select('name examType startDate academicYear createdAt').lean();
    const years: any[] = await Year.find({ _id: { $in: [...new Set(exams.map(e => String(e.academicYear)).filter(Boolean))].map(i => new Types.ObjectId(i)) } }).select('name').lean();
    const yName = new Map(years.map(y => [String(y._id), y.name]));
    return exams
      .map(e => ({ id: String(e._id), name: e.name || 'Exam', type: e.examType || '', date: e.startDate || e.createdAt || null, yearName: yName.get(String(e.academicYear)) || '', yearId: e.academicYear ? String(e.academicYear) : '' }))
      .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());
  }
  private async subjectMap(code: string): Promise<Map<string, SubjectInfo>> {
    const Subject = await this.m(code, 'Subject');
    const rows: any[] = await Subject.find({}).select('name code').lean();
    return new Map(rows.map(s => [String(s._id), { id: String(s._id), name: s.name, code: s.code || '' }]));
  }

  /** All years, oldest first, with their stage relative to the current year */
  private async yearList(code: string): Promise<YearInfo[]> {
    const Year = await this.m(code, 'AcademicYear');
    const ys: any[] = await Year.find({}).select('name startDate endDate isCurrent').sort({ startDate: 1 }).lean();
    const cur = ys.find(y => y.isCurrent);
    return ys.map(y => ({
      id: String(y._id), name: y.name, startDate: y.startDate || null, endDate: y.endDate || null,
      stage: y.isCurrent ? 'current' : !cur ? 'later' : new Date(y.startDate) < new Date(cur.startDate) ? 'past' : 'next',
    }));
  }
  private static readonly OUTCOME: Record<string, string> = { promoted: 'Promoted', retained: 'Kept back', graduated: 'Graduated', passed: 'Passed', failed: 'Failed', transferred: 'Left the school', withdrawn: 'Withdrawn' };

  // ───────────────────────── student ─────────────────────────

  /** `publishedOnly`: for students and parents, who only see marks after the school publishes them (class averages too). */
  async student(code: string, studentId: string, opts: { publishedOnly?: boolean } = {}) {
    const pub = opts.publishedOnly ? { isPublished: true } : {};
    const sid = this.oid(studentId, 'student');
    const [Student, Result, Class, Attendance] = await Promise.all(['Student', 'Result', 'Class', 'Attendance'].map(n => this.m(code, n)));
    const st: any = await Student.findById(sid).select('firstName lastName photo currentClass currentSection').lean();
    if (!st) throw new NotFoundException('Student not found');
    const cls: any = st.currentClass ? await Class.findById(st.currentClass).select('name').lean() : null;

    const mine: any[] = await Result.find({ student: sid, ...pub }).select('exam class subjects').lean();
    const examIds = [...new Set(mine.map(r => String(r.exam)))].map(i => new Types.ObjectId(i));
    const classIds = [...new Set(mine.map(r => String(r.class)))].map(i => new Types.ObjectId(i));
    const myClassAt = new Map(mine.map(r => [String(r.exam), String(r.class)]));

    // class averages per exam and subject, and each classmate's overall % per exam (for averages and rank)
    const [bySubject, byStudent, exams, subjects, att, passMark] = await Promise.all([
      examIds.length ? Result.aggregate([
        { $match: { exam: { $in: examIds }, class: { $in: classIds }, ...pub } },
        { $unwind: '$subjects' },
        { $match: { 'subjects.maxMarks': { $gt: 0 } } },
        { $group: { _id: { exam: '$exam', class: '$class', subject: '$subjects.subject' }, avg: { $avg: { $multiply: [{ $divide: ['$subjects.obtainedMarks', '$subjects.maxMarks'] }, 100] } } } },
      ]) : Promise.resolve([]),
      examIds.length ? Result.aggregate([
        { $match: { exam: { $in: examIds }, class: { $in: classIds }, ...pub } },
        { $unwind: '$subjects' },
        { $match: { 'subjects.maxMarks': { $gt: 0 } } },
        { $group: { _id: { exam: '$exam', class: '$class', student: '$student' }, pct: { $avg: { $multiply: [{ $divide: ['$subjects.obtainedMarks', '$subjects.maxMarks'] }, 100] } } } },
      ]) : Promise.resolve([]),
      this.examInfos(code, examIds),
      this.subjectMap(code),
      Attendance.aggregate([
        { $match: { 'records.student': sid } },
        { $unwind: '$records' },
        { $match: { 'records.student': sid } },
        { $group: { _id: '$records.status', n: { $sum: 1 } } },
      ]),
      this.passMark(code),
    ]);

    const classSubjectAvg = new Map<string, number>();
    for (const g of bySubject as any[]) if (myClassAt.get(String(g._id.exam)) === String(g._id.class)) classSubjectAvg.set(`${g._id.exam}|${g._id.subject}`, g.avg);
    const classExamAvg = new Map<string, number>();
    const rank = new Map<string, { rank: number; size: number }>();
    const perExam = new Map<string, { student: string; pct: number }[]>();
    for (const g of byStudent as any[]) {
      const e = String(g._id.exam);
      if (myClassAt.get(e) !== String(g._id.class)) continue;
      (perExam.get(e) || perExam.set(e, []).get(e)!).push({ student: String(g._id.student), pct: g.pct });
    }
    for (const [e, rows] of perExam) {
      classExamAvg.set(e, rows.reduce((a, r) => a + r.pct, 0) / rows.length);
      const me = rows.find(r => r.student === String(sid));
      if (me) rank.set(e, { rank: 1 + rows.filter(r => r.pct > me.pct + 1e-9).length, size: rows.length });
    }
    const marks = mine.flatMap(r => (r.subjects || []).filter((s: any) => s?.subject && s.maxMarks > 0 && Number.isFinite(s.obtainedMarks))
      .map((s: any) => ({ examId: String(r.exam), subjectId: String(s.subject), pct: (s.obtainedMarks / s.maxMarks) * 100 })));
    const counts: AttendanceCounts = { total: 0, present: 0, late: 0, absent: 0, halfDay: 0, excused: 0 };
    for (const a of att as any[]) {
      counts.total += a.n;
      if (a._id === 'present') counts.present += a.n; else if (a._id === 'late') counts.late += a.n; else if (a._id === 'absent') counts.absent += a.n;
      else if (a._id === 'half_day') counts.halfDay += a.n; else if (a._id === 'excused' || a._id === 'leave') counts.excused += a.n;
    }
    const result: any = analyseStudent({
      student: { id: String(st._id), name: `${st.firstName} ${st.lastName || ''}`.trim(), firstName: st.firstName, className: cls?.name || '', section: st.currentSection || '', photo: st.photo },
      passMark, exams, marks, subjects, classSubjectAvg, classExamAvg, rank, attendance: counts.total ? counts : null,
    });

    // year by year: every academic year with results, attendance or a class
    const Enrollment = await this.m(code, 'Enrollment');
    const [years, attByYear, places] = await Promise.all([
      this.yearList(code),
      Attendance.aggregate([
        { $match: { 'records.student': sid } }, { $unwind: '$records' }, { $match: { 'records.student': sid } },
        { $group: { _id: { y: '$academicYear', s: '$records.status' }, n: { $sum: 1 } } },
      ]),
      Enrollment.find({ student: sid }).populate('class', 'name').sort({ updatedAt: 1 }).lean<any[]>(),
    ]);
    const attY = new Map<string, any>();
    for (const g of attByYear as any[]) {
      const k = String(g._id.y || ''); const a = attY.get(k) || { yearId: k, total: 0, present: 0, late: 0, halfDay: 0 };
      a.total += g.n; if (g._id.s === 'present') a.present += g.n; else if (g._id.s === 'late') a.late += g.n; else if (g._id.s === 'half_day') a.halfDay += g.n;
      attY.set(k, a);
    }
    const stageOf = new Map(years.map(y => [y.id, y.stage]));
    const placeBy = new Map<string, any>();
    for (const e of places) {
      if (e.status === 'completed' && !e.result) continue; // an earlier class in the same year (moved)
      const k = String(e.academicYear); const cur = placeBy.get(k);
      if (!cur || e.status !== 'active' || cur.status === 'active') placeBy.set(k, e);
    }
    const placeRows = [...placeBy.entries()].map(([yearId, e]) => ({
      yearId, className: e.class?.name || '', section: e.section || '',
      outcome: InsightsService.OUTCOME[e.result] || InsightsService.OUTCOME[e.status] || (stageOf.get(yearId) === 'current' ? 'In class now' : stageOf.get(yearId) === 'past' ? '' : 'Class booked'),
    }));
    // a year with results but no class record: take the class from the results themselves
    const examYearOf = new Map(exams.map(e => [e.id, e.yearId || '']));
    const missing = new Map<string, string>();
    for (const r of mine) { const y = examYearOf.get(String(r.exam)); if (y && !placeBy.has(y) && r.class) missing.set(y, String(r.class)); }
    if (missing.size) {
      const names: any[] = await Class.find({ _id: { $in: [...new Set(missing.values())].map(i => new Types.ObjectId(i)) } }).select('name').lean();
      const nm = new Map(names.map(c => [String(c._id), c.name]));
      for (const [y, c] of missing) placeRows.push({ yearId: y, className: nm.get(c) || '', section: '', outcome: '' });
    }
    result.years = studentYears({
      years, examYear: new Map(exams.map(e => [e.id, e.yearId || ''])), examDate: new Map(exams.map(e => [e.id, new Date(e.date || 0).getTime()])),
      marks, subjectName: new Map([...subjects.values()].map(x => [x.id, x.name])), classExamAvg, rank,
      attendance: [...attY.values()], places: placeRows,
    });
    return result;
  }

  // ───────────────────────── teacher ─────────────────────────

  async teacher(code: string, teacherId: string) {
    const tid = this.oid(teacherId, 'teacher');
    const [Teacher, Hist, Class, Year, Result, Student] = await Promise.all(['Teacher', 'TeachingHistory', 'Class', 'AcademicYear', 'Result', 'Student'].map(n => this.m(code, n)));
    const t: any = await Teacher.findById(tid).select('firstName lastName photo department designation subjectAssignments').lean();
    if (!t) throw new NotFoundException('Teacher not found');
    const [hist, openAll, classes, years, subjects, passMark] = await Promise.all([
      Hist.find({ teacher: tid }).lean(), Hist.find({ to: null }).select('teacher class section subject').lean(), Class.find({}).select('name sections').lean(), Year.find({}).select('startDate endDate isCurrent').lean(), this.subjectMap(code), this.passMark(code),
    ]);
    const clsBy = new Map((classes as any[]).map(c => [String(c._id), c]));
    const yearStart = new Map((years as any[]).map(y => [String(y._id), y.startDate]));
    const current: any = (years as any[]).find(y => y.isCurrent);

    // where and since when this teacher taught each subject: the history first, then current assignments it does not cover
    const slots: TeachingSlot[] = [];
    const key = (c: string, s: string, sub: string) => `${c}|${s}|${sub}`;
    const seenOpen = new Set<string>();
    // the history is the source of truth: if someone else teaches a section now, an old assignment does not count
    const openOther = new Set((openAll as any[]).filter(h => String(h.teacher) !== String(tid)).map(h => key(String(h.class), h.section || '', String(h.subject))));
    // when nobody is on record teaching a class/section/subject before this teacher, the marks from the start of
    // that school year are theirs too (a teacher set up mid-year, or assigned after the first exams, still gets them)
    const keysHere = (hist as any[]).map(h => ({ class: h.class, section: h.section || '', subject: h.subject }));
    const sameSlot: any[] = keysHere.length ? await Hist.find({ $or: keysHere }).select('teacher class section subject from').lean() : [];
    const yearOf = (d: any) => {
      const t0 = new Date(d).getTime();
      return (years as any[]).find(y => y.startDate && new Date(y.startDate).getTime() <= t0 && (!y.endDate || new Date(y.endDate).getTime() >= t0));
    };
    const effectiveFrom = (h: any) => {
      const k = key(String(h.class), h.section || '', String(h.subject));
      const earlier = sameSlot.some(o => key(String(o.class), o.section || '', String(o.subject)) === k && String(o.teacher) !== String(tid) && new Date(o.from).getTime() < new Date(h.from).getTime());
      if (earlier) return h.from;
      const y = yearOf(h.from) || current;
      return y?.startDate && new Date(y.startDate).getTime() < new Date(h.from).getTime() ? y.startDate : h.from;
    };
    for (const h of hist as any[]) {
      const c = clsBy.get(String(h.class)); const sub = subjects.get(String(h.subject));
      if (!c || !sub) continue;
      slots.push({ classId: String(h.class), className: c.name, section: h.section || '', subjectId: String(h.subject), subjectName: sub.name, from: effectiveFrom(h), to: h.to || null, current: !h.to });
      if (!h.to) seenOpen.add(key(String(h.class), h.section || '', String(h.subject)));
    }
    for (const a of t.subjectAssignments || []) {
      const c = clsBy.get(String(a.class)); const sub = subjects.get(String(a.subject));
      if (!c || !sub) continue;
      const secs: string[] = a.sections?.length ? a.sections : (c.sections?.length ? c.sections.map((s: any) => s.name) : ['']);
      // without history we assume the teacher has taught it since the start of that academic year
      const since = yearStart.get(String(a.academicYear)) || current?.startDate || a.startDate || a.assignedDate || new Date();
      for (const s of secs) {
        if (seenOpen.has(key(String(a.class), s, String(a.subject))) || openOther.has(key(String(a.class), s, String(a.subject)))) continue;
        seenOpen.add(key(String(a.class), s, String(a.subject)));
        slots.push({ classId: String(a.class), className: c.name, section: s, subjectId: String(a.subject), subjectName: sub.name, from: since, to: null, current: true });
      }
    }
    slots.sort((x, y) => Number(y.current) - Number(x.current) || x.className.localeCompare(y.className, undefined, { numeric: true }) || x.section.localeCompare(y.section) || x.subjectName.localeCompare(y.subjectName));

    const subjIds = [...new Set(slots.map(s => s.subjectId))].map(i => new Types.ObjectId(i));
    const raw: any[] = subjIds.length ? await Result.aggregate([
      { $match: { 'subjects.subject': { $in: subjIds } } },
      { $project: { exam: 1, class: 1, student: 1, subjects: 1 } },
      { $unwind: '$subjects' },
      { $match: { 'subjects.subject': { $in: subjIds }, 'subjects.maxMarks': { $gt: 0 } } },
      { $project: { exam: 1, class: 1, student: 1, subject: '$subjects.subject', pct: { $multiply: [{ $divide: ['$subjects.obtainedMarks', '$subjects.maxMarks'] }, 100] } } },
    ]) : [];
    const studentIds = [...new Set(raw.map(r => String(r.student)))].map(i => new Types.ObjectId(i));
    const studs: any[] = studentIds.length ? await Student.find({ _id: { $in: studentIds } }).select('firstName lastName currentSection').lean() : [];
    const secOf = new Map(studs.map(s => [String(s._id), s.currentSection || '']));
    const exams = await this.examInfos(code, [...new Set(raw.map(r => String(r.exam)))].map(i => new Types.ObjectId(i)));
    const examYear = new Map(exams.map(e => [e.id, e.yearId || '']));
    // the section a student was in during the exam's year (not today's section), so past marks count for the right teacher
    const Enrollment = await this.m(code, 'Enrollment');
    const yearIds = [...new Set(exams.map(e => e.yearId).filter(Boolean))].map(i => new Types.ObjectId(i as string));
    const enr: any[] = studentIds.length && yearIds.length ? await Enrollment.find({ student: { $in: studentIds }, academicYear: { $in: yearIds }, status: { $in: ['active', 'promoted', 'retained', 'passed', 'failed', 'completed', 'transferred', 'withdrawn'] } })
      .select('student academicYear class section status').sort({ updatedAt: 1 }).lean() : [];
    const secAt = new Map<string, string>();
    for (const e of enr) secAt.set(`${e.student}|${e.academicYear}|${e.class}`, e.section || '');
    const marks: SubjectMark[] = raw.filter(r => Number.isFinite(r.pct)).map(r => ({
      studentId: String(r.student), examId: String(r.exam), subjectId: String(r.subject), classId: String(r.class),
      section: secAt.get(`${r.student}|${examYear.get(String(r.exam))}|${r.class}`) ?? secOf.get(String(r.student)) ?? '', pct: r.pct,
    }));

    const result: any = analyseTeacher({
      teacher: { id: String(t._id), name: `${t.firstName} ${t.lastName || ''}`.trim(), firstName: t.firstName, department: t.department, designation: t.designation, photo: t.photo },
      passMark, slots, exams, marks, studentNames: new Map(studs.map(s => [String(s._id), `${s.firstName} ${s.lastName || ''}`.trim()])),
    });
    result.years = teacherYears({
      years: await this.yearList(code), examYear, passMark, slots, marks,
      examDate: new Map(exams.map(e => [e.id, new Date(e.date || 0).getTime()])),
    });
    return result;
  }
}
