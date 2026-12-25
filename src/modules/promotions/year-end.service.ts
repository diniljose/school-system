import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { moveToNextYear, undoMove } from '../../database/year-moves';

export interface YearEndActor { code: string; userId: string }

/** A row of a year that counts as "this student was in that class that year". Moves within the year are excluded. */
const SAT_IN = { $or: [{ status: { $in: ['active', 'promoted', 'retained', 'passed', 'failed'] } }, { status: 'completed', result: 'graduated' }] };
const DECIDED = ['promoted', 'retained', 'graduated'];

const oid = (v: string, what: string) => {
  if (!v || !Types.ObjectId.isValid(v)) throw new BadRequestException(`Choose a valid ${what}`);
  return new Types.ObjectId(v);
};
const sectionNames = (c: any): string[] => (c?.sections || []).map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean);

/**
 * Year end: moving every class into the next school year.
 * Each section's students are promoted, kept back or graduated; next year's places are booked and
 * students actually move when the new year becomes current.
 */
@Injectable()
export class YearEndService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private m(code: string, name: string): Promise<Model<any>> {
    if (!code) throw new BadRequestException('This needs a school account');
    return this.tenants.getTenantModel<any>(code, name);
  }

  private stage(y: any, cur: any): 'past' | 'current' | 'next' | 'later' {
    if (y.isCurrent) return 'current';
    if (!cur) return 'later';
    if (new Date(y.startDate) < new Date(cur.startDate)) return 'past';
    return 'next';
  }

  /** All years with their stage and student counts; and the default from → to pair. */
  async years(a: YearEndActor) {
    const [Y, E] = await Promise.all([this.m(a.code, 'AcademicYear'), this.m(a.code, 'Enrollment')]);
    const ys: any[] = await Y.find({}).sort({ startDate: 1 }).lean();
    const cur = ys.find((y) => y.isCurrent) || null;
    const counts = await E.aggregate([{ $match: SAT_IN }, { $group: { _id: { y: '$academicYear', s: '$student' } } }, { $group: { _id: '$_id.y', n: { $sum: 1 } } }]);
    const n = new Map(counts.map((c: any) => [String(c._id), c.n]));
    const out = ys.map((y) => ({ _id: y._id, name: y.name, startDate: y.startDate, endDate: y.endDate, isCurrent: !!y.isCurrent, students: n.get(String(y._id)) || 0, stage: this.stage(y, cur) }));
    // the "next" year is the first one starting after the current one
    let nextSeen = false;
    for (const y of out) if (y.stage === 'next') { if (nextSeen) (y as any).stage = 'later'; nextSeen = true; }
    return out;
  }

  private async pair(a: YearEndActor, fromYear?: string, toYear?: string) {
    const ys = await this.years(a);
    const cur = ys.find((y) => y.isCurrent);
    const from = fromYear ? ys.find((y) => String(y._id) === fromYear) : cur;
    if (fromYear && !from) throw new NotFoundException('Academic year not found');
    const to = toYear ? ys.find((y) => String(y._id) === toYear) : from ? ys.find((y) => new Date(y.startDate) > new Date(from.startDate)) : undefined;
    if (toYear && !to) throw new NotFoundException('Next academic year not found');
    if (from && to && new Date(to.startDate) <= new Date(from.startDate)) throw new BadRequestException(`${to.name} does not come after ${from.name}`);
    return { ys, from, to };
  }

  /** Default destination: the class's "next class", else the next higher grade; none = last class (graduates). */
  private nextOf(c: any, classes: any[]) {
    if (c.nextClass) { const n = classes.find((x) => String(x._id) === String(c.nextClass)); if (n) return n; }
    const higher = classes.filter((x) => typeof x.grade === 'number' && typeof c.grade === 'number' && x.grade > c.grade).sort((x, y) => x.grade - y.grade);
    return higher[0] || null;
  }

  /** Every class and section of the "from" year with how far its year-end has got. */
  async overview(a: YearEndActor, fromYear?: string, toYear?: string) {
    const { ys, from, to } = await this.pair(a, fromYear, toYear);
    if (!from) return { years: ys, from: null, to: null, classes: [], totals: null };
    const [C, E, S] = await Promise.all([this.m(a.code, 'Class'), this.m(a.code, 'Enrollment'), this.m(a.code, 'Student')]);
    const classes: any[] = await C.find({ isActive: { $ne: false } }).select('name grade sections nextClass').sort({ grade: 1, name: 1 }).lean();
    const rows: any[] = await E.find({ academicYear: from._id, ...SAT_IN }).select('student class section status result updatedAt').lean();
    // one row per student (active first, then latest)
    const per = new Map<string, any>();
    for (const r of rows.sort((x, y) => (x.status === 'active' ? 0 : 1) - (y.status === 'active' ? 0 : 1) || +new Date(y.updatedAt) - +new Date(x.updatedAt))) {
      if (!per.has(String(r.student))) per.set(String(r.student), r);
    }
    // students who have left the school are not part of the year end
    const leftIds = new Set((await S.find({ _id: { $in: [...per.keys()].map((k) => new Types.ObjectId(k)) }, status: { $in: ['transferred_out', 'dropped', 'inactive', 'rejected', 'pending_approval'] } }).distinct('_id')).map(String));
    const nextRows: any[] = to ? await E.find({ academicYear: to._id, status: 'active' }).select('student class section').lean() : [];
    const nextOf = new Map(nextRows.map((r) => [String(r.student), r]));
    const cname = new Map(classes.map((c) => [String(c._id), c.name]));

    const key = (c: any, s: string) => `${c}|${s}`;
    const box = new Map<string, any>();
    for (const [sid, r] of per) {
      if (leftIds.has(sid)) continue;
      const k = key(r.class, r.section || '');
      const b = box.get(k) || { students: 0, promoted: 0, retained: 0, graduated: 0, waiting: 0, next: new Map<string, number>() };
      b.students++;
      const outcome = DECIDED.includes(r.result) ? r.result : r.status === 'promoted' ? 'promoted' : r.status === 'retained' ? 'retained' : null;
      if (outcome) b[outcome]++; else b.waiting++;
      const nx = nextOf.get(sid);
      if (nx && outcome) { const nk = `${nx.class}|${nx.section || ''}`; b.next.set(nk, (b.next.get(nk) || 0) + 1); }
      box.set(k, b);
    }
    const totals = { students: 0, decided: 0, waiting: 0, sections: 0, sectionsDone: 0, placedNext: nextRows.length, notPlacedNext: 0 };
    const out = classes.map((c) => {
      const nxt = this.nextOf(c, classes);
      const secs = sectionNames(c).length ? sectionNames(c) : [''];
      const extra = [...box.keys()].filter((k) => k.startsWith(String(c._id) + '|')).map((k) => k.split('|')[1]).filter((s) => !secs.includes(s));
      const sections = [...secs, ...extra].map((s) => {
        const b = box.get(key(c._id, s)) || { students: 0, promoted: 0, retained: 0, graduated: 0, waiting: 0, next: new Map() };
        if (b.students) { totals.sections++; if (!b.waiting) totals.sectionsDone++; }
        totals.students += b.students; totals.waiting += b.waiting; totals.decided += b.students - b.waiting;
        return {
          section: s, students: b.students, promoted: b.promoted, retained: b.retained, graduated: b.graduated, waiting: b.waiting,
          state: !b.students ? 'empty' : !b.waiting ? 'done' : b.waiting === b.students ? 'todo' : 'partly',
          nextPlaces: [...b.next.entries()].map(([k, n]: any) => { const [cid, sec] = k.split('|'); return { className: cname.get(cid) || 'Class', section: sec, n }; }).sort((x, y) => y.n - x.n),
        };
      });
      return { classId: c._id, name: c.name, grade: c.grade, isLast: !nxt, defaultNext: nxt ? { classId: nxt._id, name: nxt.name } : null, sections };
    });
    if (to) {
      const active = await S.find({ status: 'active' }).distinct('_id');
      const placed = new Set(nextRows.map((r) => String(r.student)));
      const grads = new Set(rows.filter((r) => r.result === 'graduated').map((r) => String(r.student)));
      totals.notPlacedNext = active.filter((id: any) => !placed.has(String(id)) && !grads.has(String(id))).length;
    }
    return { years: ys, from, to: to || null, classes: out, totals };
  }

  /** One section's students with their year-end state; plus where they can go. */
  async section(a: YearEndActor, q: { fromYear: string; toYear?: string; classId: string; section?: string }) {
    const { from, to } = await this.pair(a, q.fromYear, q.toYear);
    if (!from) throw new BadRequestException('Choose the year that is ending');
    const [C, E, S, R] = await Promise.all(['Class', 'Enrollment', 'Student', 'Result'].map((n) => this.m(a.code, n)));
    const classId = oid(q.classId, 'class');
    const classes: any[] = await C.find({ isActive: { $ne: false } }).select('name grade sections nextClass').sort({ grade: 1, name: 1 }).lean();
    const c = classes.find((x) => String(x._id) === String(classId));
    if (!c) throw new NotFoundException('Class not found');
    const rows: any[] = await E.find({ academicYear: from._id, class: classId, section: q.section || '', ...SAT_IN }).lean();
    const ids = [...new Set(rows.map((r) => String(r.student)))].map((i) => new Types.ObjectId(i));
    const [studs, nextRows, marks] = await Promise.all([
      S.find({ _id: { $in: ids }, status: { $nin: ['transferred_out', 'dropped', 'inactive', 'rejected', 'pending_approval'] } }).select('firstName lastName admissionNumber photo gender rollNumber').lean<any[]>(),
      to ? E.find({ academicYear: to._id, student: { $in: ids }, status: 'active' }).populate('class', 'name').lean<any[]>() : Promise.resolve([] as any[]),
      R.aggregate([{ $match: { academicYear: from._id, student: { $in: ids } } }, { $group: { _id: '$student', avg: { $avg: '$percentage' }, exams: { $sum: 1 } } }]),
    ]);
    const byStudent = new Map<string, any>();
    for (const r of rows.sort((x, y) => (x.status === 'active' ? 1 : 0) - (y.status === 'active' ? 1 : 0))) byStudent.set(String(r.student), r);
    const nx = new Map(nextRows.map((r: any) => [String(r.student), r]));
    const mk = new Map(marks.map((m: any) => [String(m._id), m]));
    const list = studs.map((s) => {
      const r = byStudent.get(String(s._id));
      const outcome = DECIDED.includes(r?.result) ? r.result : r?.status === 'promoted' ? 'promoted' : r?.status === 'retained' ? 'retained' : 'waiting';
      const n: any = nx.get(String(s._id));
      const m: any = mk.get(String(s._id));
      return {
        _id: s._id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber, photo: s.photo, gender: s.gender, rollNumber: r?.rollNumber || s.rollNumber || '',
        outcome, next: n ? { className: n.class?.name || '', section: n.section || '' } : null,
        average: m ? Math.round(m.avg * 10) / 10 : null, exams: m?.exams || 0,
      };
    }).sort((x, y) => (x.rollNumber && y.rollNumber ? Number(x.rollNumber) - Number(y.rollNumber) : 0) || x.name.localeCompare(y.name));
    const nxt = this.nextOf(c, classes);
    const defSection = nxt ? (sectionNames(nxt).includes(q.section || '') ? q.section : sectionNames(nxt)[0] || '') : '';
    return {
      from: { _id: from._id, name: from.name }, to: to ? { _id: to._id, name: to.name, isCurrent: to.isCurrent } : null,
      class: { _id: c._id, name: c.name, section: q.section || '' }, isLast: !nxt,
      defaultNext: nxt ? { classId: nxt._id, name: nxt.name, section: defSection } : null,
      classes: classes.map((x) => ({ _id: x._id, name: x.name, sections: sectionNames(x) })),
      students: list,
    };
  }

  /** Decide a section: everyone still waiting is promoted, except those kept back (or everyone graduates). */
  async decide(a: YearEndActor, dto: { fromYear: string; toYear?: string; classId: string; section?: string; toClassId?: string; toSection?: string; keepBack?: string[]; graduate?: boolean; remarks?: string }) {
    const { from, to } = await this.pair(a, dto.fromYear, dto.toYear);
    if (!from) throw new BadRequestException('Choose the year that is ending');
    if (!to) throw new BadRequestException(`Create the academic year after ${from.name} first`);
    const [C, Pm] = await Promise.all([this.m(a.code, 'Class'), this.m(a.code, 'Promotion')]);
    const S = await this.m(a.code, 'Student');
    const cls: any = await C.findById(oid(dto.classId, 'class')).lean();
    if (!cls) throw new NotFoundException('Class not found');
    const keep = new Set((dto.keepBack || []).map(String));
    let toClass: any = null;
    let toSection = '';
    if (!dto.graduate) {
      toClass = await C.findById(oid(dto.toClassId || '', 'class to promote into')).lean();
      if (!toClass) throw new BadRequestException('The class to promote into no longer exists');
      toSection = (dto.toSection || '').trim();
      const names = sectionNames(toClass);
      if (names.length && !names.includes(toSection)) throw new BadRequestException(toSection ? `${toClass.name} has no section ${toSection}` : `Choose a section of ${toClass.name}`);
      if (String(toClass._id) === String(cls._id)) throw new BadRequestException('Promote into a higher class. To keep students in the same class, tick "Keep back" for them.');
    }
    const sec = await this.section(a, { fromYear: String(from._id), toYear: String(to._id), classId: String(cls._id), section: dto.section || '' });
    const unknown = [...keep].filter((id) => !sec.students.some((s: any) => String(s._id) === id));
    if (unknown.length) throw new BadRequestException('Some students marked "keep back" are not in this section');
    const waiting = sec.students.filter((s: any) => s.outcome === 'waiting');
    if (!waiting.length) throw new ConflictException('Everyone in this section already has a decision. Undo it first to change it.');
    const done = { promoted: 0, retained: 0, graduated: 0, failed: [] as { name: string; reason: string }[] };
    for (const w of waiting) {
      const student: any = await S.findById(w._id).lean();
      const outcome = keep.has(String(w._id)) ? 'retained' : dto.graduate ? 'graduated' : 'promoted';
      try {
        await moveToNextYear(S.db, {
          student, fromYear: from._id, toYear: to._id, fromClass: cls._id, fromSection: dto.section || '',
          toClass: outcome === 'retained' ? cls._id : toClass?._id, toSection: outcome === 'retained' ? dto.section || '' : toSection,
          outcome, percentage: w.average ?? undefined, remarks: dto.remarks, by: a.userId,
        });
        // the decision is saved above; this is the audit log, so a problem here must not report the student as failed
        await Pm.create({
          student: student._id, school: student.school, fromAcademicYear: from._id, toAcademicYear: to._id, fromClass: cls._id,
          toClass: outcome === 'promoted' ? toClass._id : outcome === 'retained' ? cls._id : undefined,
          fromSection: dto.section || '', toSection: outcome === 'promoted' ? toSection : outcome === 'retained' ? dto.section || '' : '',
          status: outcome, previousPercentage: w.average ?? undefined, remarks: dto.remarks,
          promotedBy: new Types.ObjectId(a.userId), promotedAt: new Date(),
        }).catch(() => undefined);
        done[outcome]++;
      } catch (e: any) {
        done.failed.push({ name: w.name, reason: e?.message || 'Not saved' });
      }
    }
    return { ...done, skipped: sec.students.length - waiting.length, to: { _id: to._id, name: to.name, isCurrent: to.isCurrent } };
  }

  /** Undo a section's decisions (or some students'), only while the new year has not started. */
  async undo(a: YearEndActor, dto: { fromYear: string; toYear?: string; classId: string; section?: string; studentIds?: string[] }) {
    const { from, to } = await this.pair(a, dto.fromYear, dto.toYear);
    if (!from || !to) throw new BadRequestException('Choose both years');
    if (to.isCurrent) throw new BadRequestException(`${to.name} has already started, so its classes can no longer be undone here. Move single students from the Students page.`);
    const sec = await this.section(a, { fromYear: String(from._id), toYear: String(to._id), classId: dto.classId, section: dto.section || '' });
    const only = dto.studentIds?.length ? new Set(dto.studentIds.map(String)) : null;
    const targets = sec.students.filter((s: any) => s.outcome !== 'waiting' && (!only || only.has(String(s._id))));
    if (!targets.length) throw new BadRequestException('There is nothing to undo in this section');
    const [S, Pm] = await Promise.all([this.m(a.code, 'Student'), this.m(a.code, 'Promotion')]);
    let undone = 0;
    for (const t of targets) {
      if (await undoMove(S.db, t._id, from._id, to._id)) {
        undone++;
        await Pm.deleteMany({ student: t._id, fromAcademicYear: from._id });
      }
    }
    return { undone };
  }

  /** A student's school journey: every year, every class (with moves within a year), results and transfers. */
  async journey(a: YearEndActor, studentId: string) {
    const sid = oid(studentId, 'student');
    const [S, E, T, C] = await Promise.all(['Student', 'Enrollment', 'Transfer', 'Class'].map((n) => this.m(a.code, n)));
    const st: any = await S.findById(sid).select('firstName lastName status currentClass currentSection currentAcademicYear admissionDate').lean();
    if (!st) throw new NotFoundException('Student not found');
    const ys = await this.years(a);
    const rows: any[] = await E.find({ student: sid, status: { $ne: 'pending' } }).populate('class', 'name').sort({ createdAt: 1 }).lean();
    const transfers: any[] = await T.find({ student: sid, status: { $in: ['pending', 'completed'] } }).sort({ createdAt: -1 }).lean();
    const years = ys.map((y) => {
      const mine = rows.filter((r) => String(r.academicYear) === String(y._id));
      return {
        _id: y._id, name: y.name, stage: y.stage,
        entries: mine.map((r) => ({
          className: r.class?.name || 'Class', section: r.section || '', status: r.status, result: r.result || '',
          remarks: r.remarks || '', from: r.enrollmentDate || r.createdAt, to: r.withdrawalDate || null,
          percentage: r.percentage ?? null, moved: r.status === 'completed' && !r.result,
        })),
      };
    }).filter((y) => y.entries.length).reverse();
    const cur: any = st.currentClass ? await C.findById(st.currentClass).select('name').lean() : null;
    return {
      student: { _id: st._id, name: `${st.firstName} ${st.lastName}`, status: st.status, admissionDate: st.admissionDate },
      now: cur ? { className: cur.name, section: st.currentSection || '', year: ys.find((y) => String(y._id) === String(st.currentAcademicYear))?.name || '' } : null,
      years,
      transfers: transfers.map((t) => ({ _id: t._id, status: t.status, toSchool: t.externalSchoolName, transferDate: t.transferDate, tcNumber: t.transferCertificateNumber || '' })),
    };
  }
}
