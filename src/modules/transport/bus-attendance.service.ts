import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { Transport, TransportDocument } from '../../database/schemas/transport.schema';
import { School, SchoolDocument, SchoolStatus } from '../../database/schemas/school.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { dayKey, todayIn } from '../../common/utils/school-day';
import { runsScheduledJobs } from '../../common/utils/scheduled-jobs';
import { familyStudentIds } from '../my-class/my-class.service';

export type Trip = 'morning' | 'evening';
export type BusStatus = 'on' | 'absent' | 'parent';
export interface BusSettings { enabled: boolean; morning: string; evening: string }
export interface Who { userId: string; role: string; schoolCode: string; school: string; permissions: string[]; profile?: string }

const DEFAULTS: BusSettings = { enabled: false, morning: '07:30', evening: '15:30' };
const LATE_MIN = 60; // the "not marked" reminder shows this long after the bus time
const TRIPS: Trip[] = ['morning', 'evening'];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Bus attendance. Staff tap each child who gets on the bus (morning and evening) and press Done:
 * everyone not tapped is marked absent and their family is told. A parent can say "I'll take them today"
 * (the bus does not wait) and answer an absent notice ("I know" / "they should be on the bus").
 * Only schools that switch it on see it or get reminders.
 */
@Injectable()
export class BusAttendanceService {
  private readonly logger = new Logger(BusAttendanceService.name);
  private running = false;

  constructor(
    @InjectModel(Transport.name) private readonly buses: Model<TransportDocument>,
    @InjectModel(School.name) private readonly schools: Model<SchoolDocument>,
    private readonly tenants: TenantDatabaseService,
  ) {}

  private m<T = any>(code: string, name: string): Promise<Model<T>> { return this.tenants.getTenantModel<T>(code, name); }

  // ───────────── settings and the school's clock ─────────────

  async settings(schoolId: string): Promise<BusSettings & { timezone: string; workingDays: string[] }> {
    const s: any = await this.schools.findById(schoolId).select('settings').lean();
    const b = s?.settings?.busAttendance || {};
    return {
      enabled: b.enabled === true,
      morning: HM.test(b.morning) ? b.morning : DEFAULTS.morning,
      evening: HM.test(b.evening) ? b.evening : DEFAULTS.evening,
      timezone: s?.settings?.timezone || 'Asia/Kolkata',
      workingDays: s?.settings?.workingDays || ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'],
    };
  }

  async saveSettings(schoolId: string, dto: Partial<BusSettings>) {
    const cur = await this.settings(schoolId);
    for (const k of ['morning', 'evening'] as const) {
      if (dto[k] !== undefined && !HM.test(String(dto[k]))) throw new BadRequestException(`Enter the ${k} bus time as HH:MM, for example 07:30.`);
    }
    const next: BusSettings = {
      enabled: dto.enabled === undefined ? cur.enabled : dto.enabled === true,
      morning: dto.morning ?? cur.morning,
      evening: dto.evening ?? cur.evening,
    };
    if (toMin(next.evening) <= toMin(next.morning)) throw new BadRequestException('The evening bus time must be later than the morning one.');
    await this.schools.updateOne({ _id: new Types.ObjectId(schoolId) }, { $set: { 'settings.busAttendance': next } });
    return next;
  }

  /** today's date, the time now (minutes after midnight) and whether today is a school day, on the school's own clock */
  private async clock(code: string, s: { timezone: string; workingDays: string[] }, now = new Date()) {
    const day = todayIn(s.timezone, now);
    const date = dayKey(day);
    let minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: s.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
      minutes = Number(p['hour']) * 60 + Number(p['minute']);
    } catch { /* keep UTC */ }
    const weekday = day.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }).toLowerCase();
    let schoolDay = (s.workingDays || []).map(d => String(d).toLowerCase()).includes(weekday);
    if (schoolDay) {
      const Ev = await this.m(code, 'SchoolEvent').catch(() => null);
      const end = new Date(+day + 86_400_000 - 1);
      if (Ev && await Ev.exists({ type: 'holiday', startDate: { $lte: end }, endDate: { $gte: day } })) schoolDay = false;
    }
    return { date, minutes, schoolDay };
  }

  /** the trip to open by default: morning until halfway between the two bus times */
  private suggestTrip(s: BusSettings, minutes: number): Trip {
    return minutes < (toMin(s.morning) + toMin(s.evening)) / 2 ? 'morning' : 'evening';
  }

  private async requireOn(schoolId: string) {
    const s = await this.settings(schoolId);
    if (!s.enabled) throw new ForbiddenException('Bus attendance is switched off for this school. A principal can switch it on in Settings.');
    return s;
  }

  // ───────────── staff ─────────────

  private async busList(schoolId: string) {
    return this.buses.find({ school: new Types.ObjectId(schoolId), isActive: { $ne: false }, status: { $nin: ['retired'] } })
      .select('vehicleNumber vehicleType routeName routeNumber stops driver attendant assignedStudents capacity status').sort({ vehicleNumber: 1 }).lean();
  }

  /** only children who are still at school count (a child who left keeps their old bus place until someone removes it) */
  private async activeIds(code: string, ids: any[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const Student = await this.m(code, 'Student');
    const rows: any[] = await Student.find({ _id: { $in: ids }, status: 'active' }).select('_id').lean();
    return new Set(rows.map(r => String(r._id)));
  }

  /** Every bus with how far today's morning and evening marking has got, and whether it is late. */
  async today(who: Who) {
    const s = await this.requireOn(who.school);
    const { date, minutes, schoolDay } = await this.clock(who.schoolCode, s);
    const list: any[] = await this.busList(who.school);
    const [Mark, TripM] = await Promise.all([this.m(who.schoolCode, 'BusMark'), this.m(who.schoolCode, 'BusTrip')]);
    const ids = list.map(b => b._id);
    const [marks, trips]: any[][] = await Promise.all([
      Mark.find({ bus: { $in: ids }, date }).select('bus trip status student').lean(),
      TripM.find({ bus: { $in: ids }, date }).lean(),
    ]);
    const buses = [];
    for (const b of list) {
      const kids = await this.activeIds(who.schoolCode, (b.assignedStudents || []).map((a: any) => a.student));
      const row: any = { id: String(b._id), vehicleNumber: b.vehicleNumber, routeName: b.routeName || '', total: kids.size };
      for (const t of TRIPS) {
        const mine = marks.filter(x => String(x.bus) === String(b._id) && x.trip === t && kids.has(String(x.student)));
        const done: any = trips.find(x => String(x.bus) === String(b._id) && x.trip === t && x.doneAt);
        row[t] = {
          on: mine.filter(x => x.status === 'on').length,
          absent: mine.filter(x => x.status === 'absent').length,
          parent: mine.filter(x => x.status === 'parent').length,
          done: !!done, doneAt: done?.doneAt || null, doneByName: done?.doneByName || '',
          late: schoolDay && kids.size > 0 && !done && minutes >= toMin(s[t]) + LATE_MIN,
        };
      }
      buses.push(row);
    }
    return { date, schoolDay, trip: this.suggestTrip(s, minutes), times: { morning: s.morning, evening: s.evening }, buses };
  }

  /** The children on one bus for one trip, in stop order, with what has been marked. */
  async sheet(who: Who, busId: string, trip: Trip, date?: string) {
    const s = await this.requireOn(who.school);
    const clock = await this.clock(who.schoolCode, s);
    const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : clock.date;
    const b: any = await this.oneBus(who.school, busId);
    const Student = await this.m(who.schoolCode, 'Student');
    const assigned = b.assignedStudents || [];
    const studs: any[] = await Student.find({ _id: { $in: assigned.map((a: any) => a.student) }, status: 'active' })
      .select('firstName lastName admissionNumber currentClass currentSection photo').populate('currentClass', 'name').lean();
    const [Mark, TripM] = await Promise.all([this.m(who.schoolCode, 'BusMark'), this.m(who.schoolCode, 'BusTrip')]);
    const [marks, t]: any[] = await Promise.all([
      Mark.find({ date: day, trip, student: { $in: studs.map(x => x._id) } }).lean(),
      TripM.findOne({ bus: b._id, date: day, trip }).lean(),
    ]);
    const order = new Map<string, number>((b.stops || []).map((x: any, i: number) => [String(x.name || '').toLowerCase(), Number(x.order ?? i)]));
    const students = studs.map(st => {
      const a = assigned.find((x: any) => String(x.student) === String(st._id)) || {};
      const mk: any = marks.find((x: any) => String(x.student) === String(st._id));
      return {
        id: String(st._id), name: `${st.firstName || ''} ${st.lastName || ''}`.trim(), admissionNumber: st.admissionNumber || '',
        className: st.currentClass?.name || '', section: st.currentSection || '', photo: st.photo || '',
        stop: a.stop || '', time: trip === 'morning' ? a.pickupTime || '' : a.dropTime || '',
        status: mk?.status || null, byKind: mk?.byKind || null, byName: mk?.byName || '', at: mk?.at || null, reply: mk?.reply || null,
        _order: order.get(String(a.stop || '').toLowerCase()) ?? 999,
      };
    }).sort((x, y) => x._order - y._order || x.stop.localeCompare(y.stop) || x.name.localeCompare(y.name)).map(({ _order, ...r }) => r);
    return {
      bus: { id: String(b._id), vehicleNumber: b.vehicleNumber, routeName: b.routeName || '', driver: b.driver || null, attendant: b.attendant || null },
      date: day, trip, today: day === clock.date, done: !!t?.doneAt, doneAt: t?.doneAt || null, doneByName: t?.doneByName || '',
      students,
    };
  }

  private async oneBus(schoolId: string, busId: string) {
    if (!Types.ObjectId.isValid(busId)) throw new NotFoundException('Bus not found');
    const b: any = await this.buses.findOne({ _id: new Types.ObjectId(busId), school: new Types.ObjectId(schoolId) }).lean();
    if (!b) throw new NotFoundException('Bus not found');
    return b;
  }

  /** Staff mark one child: on the bus, absent, the family takes them, or clear the mark. Today only. */
  async mark(who: Who, busId: string, studentId: string, trip: Trip, status: BusStatus | null) {
    const s = await this.requireOn(who.school);
    const { date } = await this.clock(who.schoolCode, s);
    const b: any = await this.oneBus(who.school, busId);
    if (!(b.assignedStudents || []).some((a: any) => String(a.student) === String(studentId))) throw new BadRequestException('This child is not on this bus.');
    if (!(await this.activeIds(who.schoolCode, [new Types.ObjectId(studentId)])).has(String(studentId))) throw new BadRequestException('This child is no longer at the school.');
    const Mark = await this.m(who.schoolCode, 'BusMark');
    const key = { date, trip, student: new Types.ObjectId(studentId) };
    if (status === null) {
      await Mark.deleteOne(key);
      return { status: null };
    }
    const byName = await this.nameOf(who.schoolCode, who.userId);
    const prev: any = await Mark.findOne(key).lean();
    const row: any = await Mark.findOneAndUpdate(key, {
      $set: { bus: b._id, status, by: new Types.ObjectId(who.userId), byName, byKind: 'staff', at: new Date() },
      // a new mark replaces an earlier answer from the family
      ...(prev?.status !== status ? { $unset: { reply: 1, replyAt: 1, replyBy: 1 } } : {}),
    }, { upsert: true, new: true }).lean();
    if (status === 'on' && !row.toldOnAt) await this.tellFamily(who, [studentId], trip, 'on', b);
    if (status === 'absent' && !row.toldAbsentAt) await this.tellFamily(who, [studentId], trip, 'absent', b);
    return { status: row.status, byName: row.byName, at: row.at };
  }

  /** Done: every child not marked yet is marked absent and their family is told. Can be pressed again later. */
  async done(who: Who, busId: string, trip: Trip) {
    const s = await this.requireOn(who.school);
    const { date } = await this.clock(who.schoolCode, s);
    const b: any = await this.oneBus(who.school, busId);
    const kids = [...await this.activeIds(who.schoolCode, (b.assignedStudents || []).map((a: any) => a.student))];
    const [Mark, TripM] = await Promise.all([this.m(who.schoolCode, 'BusMark'), this.m(who.schoolCode, 'BusTrip')]);
    const marked: any[] = await Mark.find({ date, trip, student: { $in: kids.map(k => new Types.ObjectId(k)) } }).select('student').lean();
    const have = new Set(marked.map(x => String(x.student)));
    const missing = kids.filter(k => !have.has(k));
    const byName = await this.nameOf(who.schoolCode, who.userId);
    const now = new Date();
    for (const k of missing) {
      await Mark.updateOne({ date, trip, student: new Types.ObjectId(k) },
        { $setOnInsert: { bus: b._id, status: 'absent', by: new Types.ObjectId(who.userId), byName, byKind: 'auto', at: now } }, { upsert: true });
    }
    if (missing.length) await this.tellFamily(who, missing, trip, 'absent', b);
    await TripM.updateOne({ bus: b._id, date, trip }, { $set: { doneAt: now, doneBy: new Types.ObjectId(who.userId), doneByName: byName } }, { upsert: true });
    return { markedAbsent: missing.length, doneAt: now };
  }

  /** Bus trips that should have been marked an hour ago and were not (for the home screen). Empty when switched off. */
  async attention(who: Who) {
    const s = await this.settings(who.school);
    if (!s.enabled) return { enabled: false, items: [] };
    const t = await this.today(who);
    const items = [];
    for (const b of t.buses) for (const trip of TRIPS) if (b[trip].late) items.push({ busId: b.id, vehicleNumber: b.vehicleNumber, routeName: b.routeName, trip, time: s[trip] });
    return { enabled: true, date: t.date, items };
  }

  // ───────────── family ─────────────

  /** Each of the family's children who uses a bus, with today's morning and evening marks. */
  async mine(user: any) {
    const s = await this.settings(user.school);
    if (!s.enabled) return { enabled: false, children: [] };
    const { date, minutes, schoolDay } = await this.clock(user.schoolCode, s);
    const ids = await familyStudentIds(this.tenants, user);
    if (!ids.length) return { enabled: true, date, schoolDay, trip: this.suggestTrip(s, minutes), children: [] };
    const oids = ids.map(i => new Types.ObjectId(i));
    const list: any[] = await this.buses.find({ school: new Types.ObjectId(user.school), isActive: { $ne: false }, 'assignedStudents.student': { $in: oids } })
      .select('vehicleNumber routeName driver attendant assignedStudents').lean();
    const [Student, Mark, TripM] = await Promise.all([this.m(user.schoolCode, 'Student'), this.m(user.schoolCode, 'BusMark'), this.m(user.schoolCode, 'BusTrip')]);
    const studs: any[] = await Student.find({ _id: { $in: oids }, status: 'active' }).select('firstName lastName').lean();
    const marks: any[] = await Mark.find({ date, student: { $in: oids } }).lean();
    const trips: any[] = await TripM.find({ date, bus: { $in: list.map(b => b._id) } }).lean();
    const children = [];
    for (const st of studs) {
      const b = list.find(x => (x.assignedStudents || []).some((a: any) => String(a.student) === String(st._id)));
      if (!b) continue;
      const a = b.assignedStudents.find((x: any) => String(x.student) === String(st._id)) || {};
      const row: any = {
        id: String(st._id), name: `${st.firstName || ''} ${st.lastName || ''}`.trim(),
        bus: { vehicleNumber: b.vehicleNumber, routeName: b.routeName || '', stop: a.stop || '', pickupTime: a.pickupTime || '', dropTime: a.dropTime || '',
          driverPhone: b.driver?.phone || '', attendantPhone: b.attendant?.phone || '' },
      };
      for (const t of TRIPS) {
        const mk = marks.find(x => String(x.student) === String(st._id) && x.trip === t);
        const done = trips.some(x => String(x.bus) === String(b._id) && x.trip === t && x.doneAt);
        row[t] = { status: mk?.status || null, byKind: mk?.byKind || null, byName: mk?.byName || '', at: mk?.at || null, reply: mk?.reply || null, done,
          // the family can still say "I'll take them" until staff have marked the child or finished the trip
          canTake: schoolDay && !done && (!mk || mk.byKind === 'parent') };
      }
      children.push(row);
    }
    return { enabled: true, date, schoolDay, trip: this.suggestTrip(s, minutes), children };
  }

  private async myChild(user: any, studentId: string) {
    const ids = (await familyStudentIds(this.tenants, user)).map(String);
    if (!ids.includes(String(studentId))) throw new ForbiddenException('You can only change your own child.');
    const b: any = await this.buses.findOne({ school: new Types.ObjectId(user.school), isActive: { $ne: false }, 'assignedStudents.student': new Types.ObjectId(studentId) }).lean();
    if (!b) throw new BadRequestException('Your child does not use a school bus.');
    return b;
  }

  /** The family says they will take (or no longer take) the child themselves this trip, today. */
  async familyTakes(user: any, studentId: string, trip: Trip, takes: boolean) {
    const s = await this.requireOn(user.school);
    const { date, schoolDay } = await this.clock(user.schoolCode, s);
    if (!schoolDay) throw new BadRequestException('There is no school bus today.');
    const b = await this.myChild(user, studentId);
    const [Mark, TripM] = await Promise.all([this.m(user.schoolCode, 'BusMark'), this.m(user.schoolCode, 'BusTrip')]);
    if (await TripM.exists({ bus: b._id, date, trip, doneAt: { $ne: null } })) throw new BadRequestException(`The ${trip} bus has already left. Please call the school if plans changed.`);
    const key = { date, trip, student: new Types.ObjectId(studentId) };
    const cur: any = await Mark.findOne(key).lean();
    if (cur && cur.byKind !== 'parent') {
      throw new BadRequestException(cur.status === 'on' ? 'Your child is already on the bus.' : 'The bus staff have already marked your child. Please call the school if plans changed.');
    }
    if (!takes) { await Mark.deleteOne(key); return { status: null }; }
    const byName = await this.nameOf(user.schoolCode, user.userId);
    await Mark.updateOne(key, { $set: { bus: b._id, status: 'parent', by: new Types.ObjectId(user.userId), byName, byKind: 'parent', at: new Date() } }, { upsert: true });
    return { status: 'parent' };
  }

  /** The family answers an absent mark: "ok" (they know) or "missing" (the child should be on the bus: the school is alerted). */
  async reply(user: any, studentId: string, trip: Trip, answer: 'ok' | 'missing') {
    const s = await this.requireOn(user.school);
    const { date } = await this.clock(user.schoolCode, s);
    const b = await this.myChild(user, studentId);
    const Mark = await this.m(user.schoolCode, 'BusMark');
    const key = { date, trip, student: new Types.ObjectId(studentId) };
    const cur: any = await Mark.findOne(key).lean();
    if (!cur || cur.status !== 'absent') throw new BadRequestException('Your child is not marked absent for this bus.');
    const byName = await this.nameOf(user.schoolCode, user.userId);
    await Mark.updateOne(key, { $set: { reply: answer, replyAt: new Date(), replyBy: byName } });
    if (answer === 'missing') {
      const Student = await this.m(user.schoolCode, 'Student');
      const st: any = await Student.findById(studentId).select('firstName lastName').lean();
      const name = `${st?.firstName || ''} ${st?.lastName || ''}`.trim() || 'A child';
      const staff = await this.markers(user.schoolCode);
      if (cur.by && cur.byKind !== 'parent') staff.add(String(cur.by));
      await this.send(user.schoolCode, user.school, [...staff], {
        title: `Check the bus now: ${name} may be missing`,
        message: `${name} was marked not on bus ${b.vehicleNumber} (${trip}), but ${byName || 'the family'} says they should be on it. Please check the bus and call the family.`,
        priority: 'urgent', type: 'alert', link: '/bus-attendance', senderName: byName || 'Family', sender: user.userId,
      });
    }
    return { reply: answer };
  }

  // ───────────── telling people ─────────────

  private async tellFamily(who: Who, studentIds: string[], trip: Trip, what: 'on' | 'absent', b: any) {
    const code = who.schoolCode;
    const [Student, Parent, Mark, User] = await Promise.all([this.m(code, 'Student'), this.m(code, 'Parent'), this.m(code, 'BusMark'), this.m(code, 'User')]);
    const oids = studentIds.map(i => new Types.ObjectId(i));
    const studs: any[] = await Student.find({ _id: { $in: oids } }).select('firstName lastName user parents').lean();
    const parentIds = [...new Set(studs.flatMap(st => (st.parents || []).map(String)))].map(x => new Types.ObjectId(x));
    const parents: any[] = await Parent.find({ isActive: { $ne: false }, $or: [{ children: { $in: oids } }, { _id: { $in: parentIds } }] }).select('user children').lean();
    // a parent's login points to the parent (profile), and older records also keep it on the parent (user)
    const logins: any[] = await User.find({ isActive: { $ne: false }, $or: [
      { role: 'parent', profile: { $in: parents.map(p => p._id) } },
      { role: 'student', profile: { $in: oids } },
    ] }).select('_id role profile').lean();
    for (const p of parents) p.logins = [...(p.user ? [String(p.user)] : []), ...logins.filter(u => u.role === 'parent' && String(u.profile) === String(p._id)).map(u => String(u._id))];
    const { date } = await this.clock(code, await this.settings(who.school));
    const when = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: (await this.settings(who.school)).timezone });
    for (const st of studs) {
      const to = new Set<string>();
      if (st.user) to.add(String(st.user));
      for (const u of logins) if (u.role === 'student' && String(u.profile) === String(st._id)) to.add(String(u._id));
      for (const p of parents) if ((p.children || []).some((c: any) => String(c) === String(st._id)) || (st.parents || []).some((x: any) => String(x) === String(p._id))) p.logins.forEach((x: string) => to.add(x));
      const name = `${st.firstName || ''} ${st.lastName || ''}`.trim() || 'Your child';
      if (to.size) {
        await this.send(code, who.school, [...to], what === 'on'
          ? { title: `${name} is on the bus`, message: `${name} got on bus ${b.vehicleNumber} (${trip}) at ${when}.`, priority: 'medium', type: 'general', link: '/my-bus', senderName: 'School bus', sender: who.userId }
          : { title: `${name} was not on the bus`, message: `${name} was not on bus ${b.vehicleNumber} this ${trip}. Open the app and tell us if you know, or if they should be on the bus.`, priority: 'high', type: 'alert', link: '/my-bus', senderName: 'School bus', sender: who.userId, action: true });
      }
      await Mark.updateOne({ date, trip, student: st._id }, { $set: what === 'on' ? { toldOnAt: new Date() } : { toldAbsentAt: new Date() } });
    }
  }

  /** Saves an in-app notice; true when it was saved. Automatic notices name the principal as sender (a sender is required). */
  private async send(code: string, schoolId: string, userIds: string[], n: { title: string; message: string; priority: string; type: string; link: string; senderName: string; sender?: string; action?: boolean }): Promise<boolean> {
    const to = [...new Set(userIds.filter(x => Types.ObjectId.isValid(x)))];
    if (!to.length) return false;
    const [Notification, User] = await Promise.all([this.m(code, 'Notification'), this.m(code, 'User')]);
    let sender = n.sender && Types.ObjectId.isValid(n.sender) ? n.sender : '';
    if (!sender) {
      const head: any = await User.findOne({ role: 'principal', isActive: { $ne: false } }).select('_id').lean();
      sender = head ? String(head._id) : to[0];
    }
    const now = new Date();
    return Notification.create({
      school: new Types.ObjectId(schoolId), title: n.title, message: n.message, type: n.type, priority: n.priority, status: 'sent',
      recipientType: 'individual', recipientModel: 'User', recipients: to.map(x => new Types.ObjectId(x)),
      sender: new Types.ObjectId(sender), senderName: n.senderName,
      audienceLabel: 'Bus attendance', sentAt: now, readBy: [],
      ...(n.action ? { actionRequired: { type: 'bus-reply', link: n.link } } : {}),
      metadata: { link: n.link, kind: 'bus-attendance' },
      channels: [{ type: 'in-app', enabled: true, sentAt: now, status: 'sent' }],
      statistics: { totalRecipients: to.length, sent: to.length, delivered: to.length, read: 0, failed: 0, lastUpdated: now },
      sendEmail: false, sendSMS: false, sendPush: false, sendInApp: true,
    }).then(() => true).catch((e: any) => { this.logger.warn(`[${code}] bus notice not sent: ${e?.message}`); return false; });
  }

  /** Everyone whose role can mark the bus (principal, bus attendants, anyone given it). */
  private async markers(code: string): Promise<Set<string>> {
    const [Role, User] = await Promise.all([this.m(code, 'Role'), this.m(code, 'User')]);
    const roles: any[] = await Role.find({ isActive: { $ne: false }, permissions: 'bus-attendance:mark' }).select('code').lean();
    const codes = roles.map(r => r.code);
    if (!codes.length) return new Set();
    const users: any[] = await User.find({ isActive: { $ne: false }, $or: [{ roleCode: { $in: codes } }, { role: { $in: codes }, roleCode: { $in: [null, ''] } }] }).select('_id').lean();
    return new Set(users.map(u => String(u._id)));
  }

  private async nameOf(code: string, userId: string): Promise<string> {
    if (!Types.ObjectId.isValid(userId)) return '';
    const u: any = await (await this.m(code, 'User')).findById(userId).select('firstName lastName').lean();
    return u ? `${u.firstName || ''} ${u.lastName === '-' ? '' : u.lastName || ''}`.trim() : '';
  }

  // ───────────── reminder ─────────────

  /** Every 10 minutes: a trip still not marked an hour after its bus time gets one reminder to the people who mark. */
  @Cron('0 */10 * * * *', { name: 'bus-attendance-reminder' })
  async remind(): Promise<void> {
    if (!runsScheduledJobs() || this.running) return;
    this.running = true;
    try {
      const schools: any[] = await this.schools.find({ status: SchoolStatus.ACTIVE, 'settings.busAttendance.enabled': true }).select('_id code').lean();
      for (const sc of schools) {
        try { await this.remindSchool(String(sc._id), sc.code); } catch (e: any) { this.logger.warn(`[${sc.code}] bus reminder skipped: ${e?.message}`); }
      }
    } finally { this.running = false; }
  }

  async remindSchool(schoolId: string, code: string) {
    const s = await this.settings(schoolId);
    if (!s.enabled) return 0;
    const { date, minutes, schoolDay } = await this.clock(code, s);
    if (!schoolDay) return 0;
    const due = TRIPS.filter(t => minutes >= toMin(s[t]) + LATE_MIN);
    if (!due.length) return 0;
    const TripM = await this.m(code, 'BusTrip');
    let sent = 0;
    for (const b of await this.busList(schoolId) as any[]) {
      if (!(await this.activeIds(code, (b.assignedStudents || []).map((a: any) => a.student))).size) continue;
      for (const trip of due) {
        const t: any = await TripM.findOne({ bus: b._id, date, trip }).lean();
        if (t?.doneAt || t?.remindedAt) continue;
        const to = await this.markers(code);
        const saved = await this.send(code, schoolId, [...to], {
          title: `Bus attendance not marked: ${b.vehicleNumber}`,
          message: `The ${trip} bus attendance for ${b.vehicleNumber}${b.routeName ? ` (${b.routeName})` : ''} has not been marked today. The bus time was ${s[trip]}.`,
          priority: 'high', type: 'reminder', link: '/bus-attendance', senderName: 'School bus',
        });
        // only remembered once it was really sent, so a failed one is tried again in 10 minutes
        if (!saved) continue;
        await TripM.updateOne({ bus: b._id, date, trip }, { $set: { remindedAt: new Date() } }, { upsert: true });
        sent++;
      }
    }
    return sent;
  }
}

function toMin(hm: string): number { const [h, m] = String(hm).split(':').map(Number); return (h || 0) * 60 + (m || 0); }
