import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { backfillEnrollments, IN_CLASS } from '../../database/enrollment-sync';
import { TenantDatabaseService } from '../../database/tenant-database.service';

/**
 * "School structure": one place that answers
 *  - what each class and section looks like (students, seats, class teacher, subject teachers),
 *  - what each teacher is responsible for (and how many students that reaches),
 *  - who can see a given student.
 * Everything is computed on the server so the screens stay fast with thousands of students.
 */

export interface Person { _id: string; name: string; photo?: string; designation?: string }
const NONE = '_'; // route token for "class without sections"

const ADMIN_ROLES = ['principal', 'vice_principal', 'school_admin', 'admin'];
const OFFICE_ROLES = ['accountant', 'receptionist', 'librarian'];

@Injectable()
export class SchoolStructureService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private async m<T = any>(code: string, name: string): Promise<Model<T>> {
    if (!code) throw new BadRequestException('This is only available inside a school.');
    return this.tenants.getTenantModel<T>(code, name);
  }

  private oid(v: any): Types.ObjectId | null {
    return v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null;
  }

  private person(t: any): Person {
    return { _id: String(t._id), name: `${t.firstName || ''} ${t.lastName || ''}`.trim() || 'Unnamed', photo: t.photo || undefined, designation: t.designation || undefined };
  }

  /** The year the screens should use: the one asked for, else the current one, else the latest. */
  async resolveYear(code: string, yearId?: string): Promise<any | null> {
    const Year = await this.m(code, 'AcademicYear');
    if (yearId && this.oid(yearId)) { const y = await Year.findById(yearId).lean(); if (y) return y; }
    return (await Year.findOne({ isCurrent: true }).lean()) || (await Year.findOne({}).sort({ startDate: -1 }).lean());
  }

  /** Active teachers' assignments, as flat lists the rest of this service works from. */
  private async assignments(code: string, year: any) {
    const [CTA, Teacher, Class] = await Promise.all([this.m(code, 'ClassTeacherAssignment'), this.m(code, 'Teacher'), this.m(code, 'Class')]);
    const yid = year?._id ? String(year._id) : null;
    const [ctas, teachers, classes] = await Promise.all([
      yid ? CTA.find({ academicYear: year._id, isClassTeacher: true, isActive: true }).lean() : Promise.resolve([]),
      Teacher.find({ isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected', 'inactive'] } })
        .select('firstName lastName photo designation department subjectAssignments classTeacherOf classTeacherSection').lean(),
      Class.find({ isActive: { $ne: false } }).select('name grade sections subjects roomNumber capacity').sort({ grade: 1, name: 1 }).lean(),
    ]);
    const tById = new Map<string, any>(teachers.map((t: any) => [String(t._id), t]));
    const classById = new Map<string, any>(classes.map((c: any) => [String(c._id), c]));
    const sectionsOf = (c: any): string[] => (c?.sections?.length ? c.sections.map((s: any) => s.name) : ['']);

    // class teacher per class+section: assignment records first, then older fields as a fallback
    const ct = new Map<string, { teacherId: string; assignmentId?: string }>();
    for (const a of ctas as any[]) {
      if (!tById.has(String(a.teacher))) continue;
      ct.set(`${a.class}|${a.section || ''}`, { teacherId: String(a.teacher), assignmentId: String(a._id) });
    }
    // the older fields only describe today, so they are used for the current year only
    const isCurrent = !year || !!year.isCurrent;
    if (isCurrent) {
      for (const c of classes as any[]) for (const s of c.sections || []) {
        const k = `${c._id}|${s.name}`;
        if (!ct.has(k) && s.classTeacher && tById.has(String(s.classTeacher))) ct.set(k, { teacherId: String(s.classTeacher) });
      }
      for (const t of teachers as any[]) {
        if (!t.classTeacherOf) continue;
        const k = `${t.classTeacherOf}|${t.classTeacherSection || ''}`;
        if (!ct.has(k) && classById.has(String(t.classTeacherOf))) ct.set(k, { teacherId: String(t._id) });
      }
    }

    // subject teachers per class+section
    const subj: { classId: string; section: string; subjectId: string; teacherId: string }[] = [];
    for (const t of teachers as any[]) for (const a of t.subjectAssignments || []) {
      if (!a?.class || !a?.subject) continue;
      if (yid && a.academicYear && String(a.academicYear) !== yid) continue;
      const c = classById.get(String(a.class)); if (!c) continue;
      const secs = a.sections?.length ? a.sections : sectionsOf(c);
      for (const s of secs) subj.push({ classId: String(a.class), section: s, subjectId: String(a.subject), teacherId: String(t._id) });
    }
    return { teachers, tById, classes, classById, ct, subj, sectionsOf };
  }

  /**
   * Students per class+section in one academic year (with boys/girls), from that year's enrollments.
   * `notPlaced` = active students with no class in that year (e.g. not promoted into a new year yet).
   */
  private async studentCounts(code: string, year?: any) {
    const [Student, Enrollment] = await Promise.all([this.m(code, 'Student'), this.m(code, 'Enrollment')]);
    await backfillEnrollments(Student.db).catch(() => undefined);
    const map = new Map<string, { students: number; boys: number; girls: number; parents: number }>();
    if (!year?._id) return { map, noClass: 0 };
    // one place per student this year: the active enrollment, else the latest one (a section change leaves
    // an older record). Plain reads of just these fields; for 10,000 students this is several times quicker
    // than sorting and joining inside the database.
    const best = new Map<string, any>();
    const enr = await Enrollment.collection
      .find({ academicYear: year._id, status: { $in: IN_CLASS } }, { projection: { student: 1, class: 1, section: 1, status: 1, updatedAt: 1 } })
      .toArray();
    for (const e of enr) {
      const k = String(e.student);
      const cur = best.get(k);
      const better = !cur
        || (e.status === 'active' && cur.status !== 'active')
        || ((e.status === 'active') === (cur.status === 'active') && new Date(e.updatedAt || 0) > new Date(cur.updatedAt || 0));
      if (better) best.set(k, e);
    }
    const places = [...best.values()].map((e: any) => ({ _id: e.student, class: e.class, section: e.section }));
    // students' gender, status and parent count in one read, joined here
    const people = (await Student.collection
      .find({}, { projection: { gender: 1, status: 1, parents: 1 } })
      .toArray())
      .filter((x: any) => best.has(String(x._id)))
      .map((x: any) => ({ _id: x._id, gender: x.gender, status: x.status, np: Array.isArray(x.parents) ? x.parents.length : 0 }));
    const who = new Map<string, any>(people.map((x: any) => [String(x._id), x]));
    const grouped = new Map<string, any>();
    for (const e of places) {
      const st = who.get(String(e._id));
      if (!st || st.status === 'pending_approval' || st.status === 'rejected') continue;
      const key = `${e.class ?? ''}|${e.section ?? ''}|${st.gender ?? ''}`;
      const g = grouped.get(key) || { _id: { c: e.class, s: e.section ?? '', g: st.gender }, n: 0, parents: 0 };
      g.n += 1; g.parents += st.np || 0;
      grouped.set(key, g);
    }
    const rows = [...grouped.values()];
    let placed = 0;
    for (const r of rows) {
      placed += r.n;
      if (!r._id.c) continue;
      const k = `${r._id.c}|${r._id.s || ''}`;
      const v = map.get(k) || { students: 0, boys: 0, girls: 0, parents: 0 };
      v.students += r.n; v.parents += r.parents || 0;
      if (r._id.g === 'male') v.boys += r.n; else if (r._id.g === 'female') v.girls += r.n;
      map.set(k, v);
    }
    // the current year and later years can have students "waiting" for a class (a past year is history)
    let noClass = 0;
    const cur: any = year.isCurrent ? year : await (Student.db.models['AcademicYear'] as any)?.findOne({ isCurrent: true }).select('startDate').lean();
    if (year.isCurrent || (cur?.startDate && year.startDate && new Date(year.startDate) > new Date(cur.startDate))) {
      // active students minus the active ones who have a place this year (no 10,000-id $nin list)
      const active = await Student.countDocuments({ status: 'active' });
      const placedActive = people.reduce((n: number, x: any) => n + (x.status === 'active' ? 1 : 0), 0);
      noClass = Math.max(0, active - placedActive);
    }
    return { map, noClass, placed };
  }

  private async staffCounts(code: string) {
    const User = await this.m(code, 'User');
    const rows = await User.aggregate([{ $match: { isActive: { $ne: false }, role: { $in: [...ADMIN_ROLES, ...OFFICE_ROLES] } } }, { $group: { _id: '$role', n: { $sum: 1 } } }]);
    const by: Record<string, number> = {}; for (const r of rows) by[r._id] = r.n;
    return { admins: ADMIN_ROLES.reduce((s, r) => s + (by[r] || 0), 0), office: OFFICE_ROLES.filter(r => by[r]).map(r => ({ role: r, count: by[r] })) };
  }

  // ───────────────────────── classes ─────────────────────────

  async classesOverview(code: string, yearId?: string) {
    const year = await this.resolveYear(code, yearId);
    const [{ tById, classes, ct, subj, sectionsOf }, counts, Subject, staff] = await Promise.all([
      this.assignments(code, year), this.studentCounts(code, year), this.m(code, 'Subject'), this.staffCounts(code),
    ]);
    const subjects = await Subject.find({ isActive: { $ne: false } }).select('name code type').sort({ name: 1 }).lean();
    const subById = new Map<string, any>(subjects.map((s: any) => [String(s._id), s]));
    const subOut = (id: string) => { const s = subById.get(id); return s ? { _id: id, name: s.name, code: s.code } : { _id: id, name: 'Subject', code: '' }; };

    const totals = { classes: 0, sections: 0, students: 0, capacity: 0, boys: 0, girls: 0, noClassTeacher: 0, overCapacity: 0, missingSubjectTeacher: 0, studentsWithoutClass: counts.noClass };
    const out = (classes as any[]).map(c => {
      const sections = sectionsOf(c).map(name => {
        const k = `${c._id}|${name}`;
        const cnt = counts.map.get(k) || { students: 0, boys: 0, girls: 0, parents: 0 };
        const secDef = (c.sections || []).find((s: any) => s.name === name);
        const capacity = Number(secDef?.capacity ?? (c.sections?.length ? 0 : c.capacity)) || 0;
        const ctRec = ct.get(k);
        const classTeacher = ctRec ? this.person(tById.get(ctRec.teacherId)) : null;
        const st = subj.filter(x => x.classId === String(c._id) && x.section === name);
        const bySubject = new Map<string, string>(); // one teacher shown per subject (first wins)
        for (const x of st) if (!bySubject.has(x.subjectId)) bySubject.set(x.subjectId, x.teacherId);
        const classSubjects = new Set<string>([...(c.subjects || []).map(String), ...bySubject.keys()]);
        const subjectRows = [...classSubjects].filter(id => subById.has(id)).map(id => ({
          subject: subOut(id), teacher: bySubject.has(id) ? this.person(tById.get(bySubject.get(id)!)) : null,
        })).sort((a, b) => a.subject.name.localeCompare(b.subject.name));
        const missing = subjectRows.filter(r => !r.teacher).length;
        totals.sections++; totals.students += cnt.students; totals.capacity += capacity; totals.boys += cnt.boys; totals.girls += cnt.girls;
        if (!classTeacher) totals.noClassTeacher++;
        if (capacity && cnt.students > capacity) totals.overCapacity++;
        totals.missingSubjectTeacher += missing;
        return {
          name, key: name || NONE, capacity, ...cnt, classTeacher, classTeacherAssignmentId: ctRec?.assignmentId,
          subjects: subjectRows, missingSubjectTeachers: missing,
          teacherCount: new Set([...(classTeacher ? [classTeacher._id] : []), ...subjectRows.filter(r => r.teacher).map(r => r.teacher!._id)]).size,
        };
      });
      totals.classes++;
      return {
        _id: String(c._id), name: c.name, grade: c.grade, roomNumber: c.roomNumber || undefined,
        students: sections.reduce((s, x) => s + x.students, 0), capacity: sections.reduce((s, x) => s + x.capacity, 0),
        sections, hasSections: !!c.sections?.length,
      };
    });
    return { academicYear: year ? { _id: String(year._id), name: year.name, isCurrent: !!year.isCurrent } : null, totals, staff, subjects: subjects.map((s: any) => ({ _id: String(s._id), name: s.name, code: s.code })), classes: out };
  }

  /** Make one teacher the class teacher of a section (or clear it with teacherId = null). */
  async setClassTeacher(code: string, userId: string, classId: string, sectionKey: string, teacherId: string | null, yearId?: string) {
    const section = sectionKey === NONE ? '' : sectionKey;
    const [Class, Teacher, CTA] = await Promise.all([this.m(code, 'Class'), this.m(code, 'Teacher'), this.m(code, 'ClassTeacherAssignment')]);
    const cls: any = await Class.findById(this.oid(classId));
    if (!cls) throw new NotFoundException('Class not found');
    if (section && !(cls.sections || []).some((s: any) => s.name === section)) throw new BadRequestException(`${cls.name} has no section ${section}`);
    const year = await this.resolveYear(code, yearId);
    if (!year) throw new BadRequestException('Add an academic year first.');
    let teacher: any = null;
    if (teacherId) {
      teacher = await Teacher.findById(this.oid(teacherId));
      if (!teacher || teacher.isActive === false) throw new NotFoundException('Teacher not found');
    }
    const sectionMatch = section ? { section } : { section: { $in: [null, ''] } };

    // whoever was class teacher of this section stops being it
    const old = await CTA.find({ class: cls._id, academicYear: year._id, isClassTeacher: true, ...sectionMatch }).lean();
    await CTA.deleteMany({ _id: { $in: old.map((o: any) => o._id) } });
    if (teacher) await CTA.deleteMany({ class: cls._id, academicYear: year._id, teacher: teacher._id, ...sectionMatch });
    await Teacher.updateMany({ classTeacherOf: cls._id, classTeacherSection: section ? section : { $in: [null, ''] } }, { $unset: { classTeacherOf: 1, classTeacherSection: 1 } });
    if (section) {
      const s = (cls.sections || []).find((x: any) => x.name === section);
      if (s) s.classTeacher = teacher ? teacher._id : undefined;
      cls.markModified('sections'); await cls.save();
    }
    if (teacher) {
      await CTA.create({ teacher: teacher._id, class: cls._id, academicYear: year._id, section: section || null, isClassTeacher: true, isActive: true, assignedBy: this.oid(userId) || undefined, assignedAt: new Date() });
      await Teacher.updateOne({ _id: teacher._id }, { $set: { classTeacherOf: cls._id, classTeacherSection: section || undefined }, $addToSet: { assignedClasses: cls._id } });
    }
    return { classId: String(cls._id), section, classTeacher: teacher ? this.person(teacher) : null };
  }

  /** Choose who teaches a subject in one section (one teacher per subject per section). */
  /**
   * Sets (or clears) who teaches a subject in one class section. The one place this is done,
   * for the Classes, Teachers and Subjects screens alike.
   * `link` = false only takes teachers off (used when the class is being removed from the subject).
   */
  async setSubjectTeacher(code: string, classId: string, sectionKey: string, subjectId: string, teacherId: string | null, yearId?: string, link = true) {
    const section = sectionKey === NONE ? '' : sectionKey;
    const [Class, Teacher, Subject] = await Promise.all([this.m(code, 'Class'), this.m(code, 'Teacher'), this.m(code, 'Subject')]);
    const cls: any = await Class.findById(this.oid(classId)).lean();
    if (!cls) throw new NotFoundException('Class not found');
    const subject: any = await Subject.findById(this.oid(subjectId)).lean();
    if (!subject) throw new NotFoundException('Subject not found');
    const allSecs: string[] = cls.sections?.length ? cls.sections.map((s: any) => s.name) : [''];
    if (!allSecs.includes(section)) throw new BadRequestException(`${cls.name} has no section ${section}`);
    const year = await this.resolveYear(code, yearId);
    const cid = String(cls._id), sid = String(subject._id);

    // take this section away from whoever teaches the subject there now
    const current = await Teacher.find({ subjectAssignments: { $elemMatch: { class: cls._id, subject: subject._id } } });
    // remember who taught it until now (and since when), for the before/after teacher analysis
    const before: { teacher: any; since: Date }[] = [];
    for (const t of current as any[]) for (const a of t.subjectAssignments || []) {
      if (String(a.class) !== cid || String(a.subject) !== sid) continue;
      const secs: string[] = a.sections?.length ? a.sections : allSecs;
      if (secs.includes(section)) before.push({ teacher: t._id, since: a.startDate || a.assignedDate || year?.startDate || new Date() });
    }
    for (const t of current as any[]) {
      if (teacherId && String(t._id) === teacherId) continue;
      let changed = false;
      t.subjectAssignments = (t.subjectAssignments || []).flatMap((a: any) => {
        if (String(a.class) !== cid || String(a.subject) !== sid) return [a];
        const secs: string[] = a.sections?.length ? a.sections : allSecs;
        if (!secs.includes(section)) return [a];
        changed = true;
        const rest = secs.filter(s => s !== section);
        return rest.length && rest.some(Boolean) ? [{ ...(a.toObject?.() ?? a), sections: rest }] : [];
      });
      if (changed) { t.markModified('subjectAssignments'); await t.save(); }
    }

    let teacher: any = null;
    if (teacherId) {
      teacher = await Teacher.findById(this.oid(teacherId));
      if (!teacher || teacher.isActive === false) throw new NotFoundException('Teacher not found');
      const list: any[] = teacher.subjectAssignments || [];
      const a = list.find(x => String(x.class) === cid && String(x.subject) === sid);
      if (a) {
        const secs: string[] = a.sections?.length ? a.sections : [];
        if (secs.length && !secs.includes(section)) a.sections = [...secs, section].filter(s => s !== undefined);
      } else {
        list.push({ subject: subject._id, class: cls._id, sections: section ? [section] : [], academicYear: year?._id, assignedDate: new Date() });
      }
      teacher.subjectAssignments = list;
      teacher.markModified('subjectAssignments');
      teacher.subjects = [...new Set([...(teacher.subjects || []).map(String), sid])].map(x => new Types.ObjectId(x));
      teacher.assignedClasses = [...new Set([...(teacher.assignedClasses || []).map(String), cid])].map(x => new Types.ObjectId(x));
      await teacher.save();
    }
    // the subject belongs to the class from now on (both lists, so every screen agrees)
    if (link) {
      await Class.updateOne({ _id: cls._id }, { $addToSet: { subjects: subject._id } });
      await Subject.updateOne({ _id: subject._id }, { $addToSet: { classes: cls._id } });
    }
    await this.recordTeaching(code, cls._id, section, subject._id, before, teacher?._id || null).catch(() => undefined);
    const timetable = await this.moveTimetablePeriods(code, cls._id, section, subject._id, before.map(b => String(b.teacher)), teacher?._id || null, year?._id).catch(() => null);
    return { classId: cid, section, subject: { _id: sid, name: subject.name }, teacher: teacher ? this.person(teacher) : null, timetable };
  }

  /**
   * The section's timetable follows the new teacher: every period of this subject in this section goes
   * to them (also periods left from before with someone else's name). A period where the new teacher is
   * already teaching another class is left without a teacher (and listed), so nobody is in two places at once.
   */
  private async moveTimetablePeriods(code: string, classId: any, section: string, subjectId: any, _previous: string[], newTeacher: any | null, yearId?: any) {
    const TT = await this.m(code, 'Timetable');
    const q: any = { class: classId, section, isActive: true };
    if (yearId) q.academicYear = yearId;
    const tt: any = await TT.findOne(q);
    if (!tt) return { moved: 0, busy: [] as string[] };
    const mins = (t: string) => { const [h, m] = String(t || '').split(':').map(Number); return h * 60 + (m || 0); };
    const busyAt: { day: string; a: number; b: number }[] = [];
    if (newTeacher) {
      const others: any[] = await TT.find({ _id: { $ne: tt._id }, academicYear: tt.academicYear, isActive: true, 'schedule.teacher': newTeacher }).select('schedule').lean();
      for (const o of others) for (const p of o.schedule || []) if (String(p.teacher) === String(newTeacher)) busyAt.push({ day: p.day, a: mins(p.startTime), b: mins(p.endTime) });
    }
    let moved = 0;
    const busy: string[] = [];
    for (const p of tt.schedule || []) {
      if (String(p.subject) !== String(subjectId)) continue;
      if (newTeacher && String(p.teacher) === String(newTeacher)) continue;
      const a = mins(p.startTime), b = mins(p.endTime);
      if (newTeacher && busyAt.some(x => x.day === p.day && x.a < b && a < x.b)) {
        p.teacher = undefined;
        busy.push(`${p.day.charAt(0).toUpperCase()}${p.day.slice(1)} period ${p.periodNumber}`);
      } else {
        p.teacher = newTeacher || undefined;
      }
      moved++;
    }
    if (moved) { tt.markModified('schedule'); await tt.save(); }
    return { moved: moved - busy.length, busy };
  }

  /**
   * Closes the open teaching record for this class section and subject and opens one for the new teacher.
   * Teachers who taught it before history was kept get a record from their assignment date, so nothing is lost.
   */
  private async recordTeaching(code: string, classId: any, section: string, subjectId: any, before: { teacher: any; since: Date }[], newTeacher: any | null) {
    const H = await this.m(code, 'TeachingHistory');
    const now = new Date();
    const key = { class: classId, section, subject: subjectId };
    const open: any[] = await H.find({ ...key, to: null }).lean();
    if (newTeacher && open.some(o => String(o.teacher) === String(newTeacher)) && open.length === 1) return; // same teacher again
    for (const b of before) {
      if (newTeacher && String(b.teacher) === String(newTeacher)) continue;
      if (!open.some(o => String(o.teacher) === String(b.teacher))) await H.create({ ...key, teacher: b.teacher, from: new Date(b.since), to: now });
    }
    await H.updateMany({ ...key, to: null, ...(newTeacher ? { teacher: { $ne: newTeacher } } : {}) }, { $set: { to: now } });
    if (newTeacher && !open.some(o => String(o.teacher) === String(newTeacher))) {
      // the first teacher on record for this class/section/subject is counted from the start of the school year
      const first = !before.length && !(await H.exists(key));
      const year = first ? await this.resolveYear(code) : null;
      const from = first && year?.startDate && new Date(year.startDate) < now ? new Date(year.startDate) : now;
      await H.create({ ...key, teacher: newTeacher, from, to: null });
    }
  }

  // ───────────────────────── teachers ─────────────────────────

  async teachersOverview(code: string, q: { page?: number; limit?: number; search?: string; department?: string; subjectId?: string; classId?: string; role?: string; status?: string; sortBy?: string; sortOrder?: string; academicYearId?: string }) {
    const year = await this.resolveYear(code, q.academicYearId);
    const Teacher = await this.m(code, 'Teacher');
    const Subject = await this.m(code, 'Subject');
    const [{ classById, ct, subj }, counts, subjects] = await Promise.all([
      this.assignments(code, year), this.studentCounts(code, year), Subject.find({}).select('name code').lean(),
    ]);
    const subById = new Map<string, any>(subjects.map((s: any) => [String(s._id), s]));

    const status = q.status || 'active';
    const filter: any = {};
    if (status === 'active') { filter.isActive = { $ne: false }; filter.status = { $nin: ['pending_approval', 'rejected', 'inactive'] }; }
    else if (status === 'inactive') filter.$or = [{ isActive: false }, { status: 'inactive' }];
    if (q.department) filter.department = q.department;
    const terms = (q.search || '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map(t => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
    if (terms.length) filter.$and = terms.map(r => ({ $or: [{ firstName: r }, { lastName: r }, { email: r }, { phone: r }, { employeeId: r }, { department: r }] }));
    const all = await Teacher.find(filter).select('firstName lastName email phone photo employeeId designation department isActive status joiningDate createdAt').lean();

    // what each teacher is responsible for
    const ctBy = new Map<string, { classId: string; section: string }[]>();
    for (const [k, v] of ct) { const [classId, section] = k.split('|'); (ctBy.get(v.teacherId) || ctBy.set(v.teacherId, []).get(v.teacherId)!).push({ classId, section }); }
    const teachBy = new Map<string, Map<string, { subjectId: string; classId: string; sections: string[] }>>();
    for (const x of subj) {
      const m = teachBy.get(x.teacherId) || teachBy.set(x.teacherId, new Map()).get(x.teacherId)!;
      const key = `${x.subjectId}|${x.classId}`;
      const e = m.get(key) || m.set(key, { subjectId: x.subjectId, classId: x.classId, sections: [] }).get(key)!;
      if (!e.sections.includes(x.section)) e.sections.push(x.section);
    }
    const cnt = (classId: string, section: string) => counts.map.get(`${classId}|${section}`)?.students || 0;

    const rows = (all as any[]).map(t => {
      const id = String(t._id);
      const classTeacherOf = (ctBy.get(id) || []).map(x => ({ classId: x.classId, className: classById.get(x.classId)?.name || 'Class', section: x.section, students: cnt(x.classId, x.section) }));
      const teaches = [...(teachBy.get(id)?.values() || [])].map(e => ({
        subject: { _id: e.subjectId, name: subById.get(e.subjectId)?.name || 'Subject', code: subById.get(e.subjectId)?.code || '' },
        class: { _id: e.classId, name: classById.get(e.classId)?.name || 'Class', grade: classById.get(e.classId)?.grade ?? 0 },
        sections: e.sections.sort(), students: e.sections.reduce((s, sec) => s + cnt(e.classId, sec), 0),
      })).sort((a, b) => a.class.grade - b.class.grade || a.subject.name.localeCompare(b.subject.name));
      const reachKeys = new Set<string>([...classTeacherOf.map(x => `${x.classId}|${x.section}`), ...teaches.flatMap(e => e.sections.map(s => `${e.class._id}|${s}`))]);
      const reach = [...reachKeys].reduce((s, k) => { const [c, sec] = k.split('|'); return s + cnt(c, sec); }, 0);
      return {
        _id: id, firstName: t.firstName, lastName: t.lastName, name: `${t.firstName || ''} ${t.lastName || ''}`.trim(), email: t.email, phone: t.phone, photo: t.photo,
        employeeId: t.employeeId, designation: t.designation, department: t.department, isActive: t.isActive !== false && t.status !== 'inactive', status: t.status, joiningDate: t.joiningDate, createdAt: t.createdAt,
        classTeacherOf, teaches, subjects: [...new Set(teaches.map(x => x.subject.name))], classesCount: new Set([...classTeacherOf.map(x => x.classId), ...teaches.map(x => x.class._id)]).size,
        sectionsCount: reachKeys.size, reach,
      };
    });

    const byRole = (r: any) => r.classTeacherOf.length ? 'class_teacher' : r.teaches.length ? 'subject_only' : 'unassigned';
    let list = rows;
    if (q.subjectId) list = list.filter(r => r.teaches.some((x: any) => x.subject._id === q.subjectId));
    if (q.classId) list = list.filter(r => r.classTeacherOf.some((x: any) => x.classId === q.classId) || r.teaches.some((x: any) => x.class._id === q.classId));
    const facets = {
      all: list.length, class_teacher: list.filter(r => byRole(r) === 'class_teacher').length,
      subject_only: list.filter(r => byRole(r) === 'subject_only').length, unassigned: list.filter(r => byRole(r) === 'unassigned').length,
      departments: Object.entries(rows.reduce((m: any, r) => { if (r.department) m[r.department] = (m[r.department] || 0) + 1; return m; }, {})).map(([name, count]) => ({ name, count })).sort((a: any, b: any) => a.name.localeCompare(b.name)),
    };
    if (q.role && ['class_teacher', 'subject_only', 'unassigned'].includes(q.role)) list = list.filter(r => byRole(r) === q.role);

    const dir = q.sortOrder === 'desc' ? -1 : 1;
    const sortKey = q.sortBy || 'name';
    list.sort((a: any, b: any) => {
      if (sortKey === 'reach') return (a.reach - b.reach) * dir || a.name.localeCompare(b.name);
      if (sortKey === 'classes') return (a.sectionsCount - b.sectionsCount) * dir || a.name.localeCompare(b.name);
      if (sortKey === 'newest') return (new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      if (sortKey === 'department') return String(a.department || '').localeCompare(String(b.department || '')) * dir || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name) * dir;
    });
    const limit = Math.min(Math.max(Number(q.limit) || 24, 1), 200);
    const page = Math.max(Number(q.page) || 1, 1);
    const total = list.length;
    return { data: list.slice((page - 1) * limit, page * limit), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), facets, academicYear: year ? { _id: String(year._id), name: year.name, isCurrent: !!year.isCurrent } : null };
  }

  // ───────────────────────── one teacher ─────────────────────────

  /** The class sections (or whole classes without sections) the signed-in teacher is class teacher of this year. */
  async classTeacherPlaces(code: string, user: any) {
    const Teacher = await this.m(code, 'Teacher');
    const uid = this.oid(user?.id || user?.sub || user?._id);
    const email = user?.email ? String(user.email).trim() : '';
    const or: any[] = [];
    if (uid) or.push({ user: uid });
    if (email) or.push({ email: { $in: [email, email.toLowerCase()] } });
    if (!or.length) return [];
    const t: any = await Teacher.findOne({ $or: or, isActive: { $ne: false } }).select('_id').lean();
    if (!t) return [];
    const year = await this.resolveYear(code);
    const { classById, ct } = await this.assignments(code, year);
    const out: { classId: string; className: string; section: string }[] = [];
    for (const [k, v] of ct) {
      if (v.teacherId !== String(t._id)) continue;
      const [classId, section] = k.split('|');
      const c = classById.get(classId); if (!c) continue;
      out.push({ classId, className: c.name, section: section || '' });
    }
    return out.sort((a, b) => a.className.localeCompare(b.className, undefined, { numeric: true }) || a.section.localeCompare(b.section));
  }

  /**
   * Where the signed-in teacher teaches this year: each class + section with the subjects they may set tests in.
   * A subject teacher gets the subjects assigned to them; a class teacher gets every subject of their own section.
   */
  async teachingPlaces(code: string, user: any, yearId?: string) {
    const [Teacher, Subject] = await Promise.all([this.m(code, 'Teacher'), this.m(code, 'Subject')]);
    const uid = this.oid(user?.id || user?.sub || user?._id);
    const email = user?.email ? String(user.email).trim() : '';
    const or: any[] = [];
    if (uid) or.push({ user: uid });
    if (email) or.push({ email: { $in: [email, email.toLowerCase()] } });
    const year = await this.resolveYear(code, yearId);
    const yearOut = year ? { _id: String(year._id), name: year.name } : null;
    if (!or.length) return { teacherId: null, academicYear: yearOut, places: [] };
    const t: any = await Teacher.findOne({ $or: or, isActive: { $ne: false } }).select('_id').lean();
    if (!t) return { teacherId: null, academicYear: yearOut, places: [] };
    const tid = String(t._id);
    const { classById, ct, subj } = await this.assignments(code, year);

    const places = new Map<string, { classId: string; section: string; classTeacher: boolean; subjects: Set<string> }>();
    const place = (classId: string, section: string) => {
      const k = `${classId}|${section}`;
      let p = places.get(k);
      if (!p) { p = { classId, section, classTeacher: false, subjects: new Set() }; places.set(k, p); }
      return p;
    };
    for (const x of subj) if (x.teacherId === tid && classById.has(x.classId)) place(x.classId, x.section).subjects.add(x.subjectId);
    for (const [k, v] of ct) {
      if (v.teacherId !== tid) continue;
      const [classId, section] = k.split('|');
      const c = classById.get(classId); if (!c) continue;
      const p = place(classId, section || '');
      p.classTeacher = true;
      for (const sid of c.subjects || []) p.subjects.add(String(sid));
      for (const x of subj) if (x.classId === classId && x.section === (section || '')) p.subjects.add(x.subjectId);
    }
    const allSubjectIds = [...new Set([...places.values()].flatMap(p => [...p.subjects]))].map(x => this.oid(x)).filter(Boolean);
    const subs: any[] = allSubjectIds.length
      ? await Subject.find({ _id: { $in: allSubjectIds }, isActive: { $ne: false } }).select('name code maxMarks passingMarks assessmentScheme classAssessmentSchemes').lean()
      : [];
    const subById = new Map(subs.map(x => [String(x._id), x]));
    const out = [...places.values()]
      .map(p => {
        const c = classById.get(p.classId);
        return {
          classId: p.classId, className: c?.name || '', grade: c?.grade ?? null, section: p.section, classTeacher: p.classTeacher,
          subjects: [...p.subjects].filter(id => subById.has(id)).map(id => subById.get(id)).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name))),
        };
      })
      .filter(p => p.subjects.length)
      .sort((a, b) => (Number(a.grade ?? 0) - Number(b.grade ?? 0)) || a.className.localeCompare(b.className) || a.section.localeCompare(b.section));
    return { teacherId: tid, academicYear: yearOut, places: out };
  }

  // ───────────────────────── students ─────────────────────────

  /** Who can see one student, and why. */
  async studentAccess(code: string, studentId: string, yearId?: string) {
    const Student = await this.m(code, 'Student');
    const s: any = await Student.findById(this.oid(studentId)).populate('parents', 'firstName lastName relationship phone user isPrimary').populate('currentClass', 'name').lean();
    if (!s) throw new NotFoundException('Student not found');
    const year = await this.resolveYear(code, yearId);
    const [{ tById, ct, subj }, User, Subject] = await Promise.all([this.assignments(code, year), this.m(code, 'User'), this.m(code, 'Subject')]);
    const classId = s.currentClass?._id ? String(s.currentClass._id) : s.currentClass ? String(s.currentClass) : '';
    const section = s.currentSection || '';
    const ctRec = classId ? ct.get(`${classId}|${section}`) : undefined;
    const teaching = classId ? subj.filter(x => x.classId === classId && x.section === section) : [];
    const subs = await Subject.find({ _id: { $in: [...new Set(teaching.map(x => x.subjectId))].map(x => new Types.ObjectId(x)) } }).select('name').lean();
    const subName = new Map(subs.map((x: any) => [String(x._id), x.name]));
    const byTeacher = new Map<string, string[]>();
    for (const x of teaching) { const l = byTeacher.get(x.teacherId) || []; const n = subName.get(x.subjectId); if (n && !l.includes(n)) l.push(n); byTeacher.set(x.teacherId, l); }
    if (ctRec) byTeacher.delete(ctRec.teacherId) ;
    const ctSubjects = ctRec ? [...new Set(teaching.filter(x => x.teacherId === ctRec.teacherId).map(x => subName.get(x.subjectId)).filter(Boolean))] : [];
    const admins = await User.find({ isActive: { $ne: false }, role: { $in: ADMIN_ROLES } }).select('firstName lastName role').limit(12).lean();
    const office = await User.aggregate([{ $match: { isActive: { $ne: false }, role: { $in: OFFICE_ROLES } } }, { $group: { _id: '$role', n: { $sum: 1 } } }]);
    return {
      student: { _id: String(s._id), name: `${s.firstName} ${s.lastName}`.trim(), className: s.currentClass?.name || '', section },
      classTeacher: ctRec && tById.get(ctRec.teacherId) ? { ...this.person(tById.get(ctRec.teacherId)), subjects: ctSubjects } : null,
      subjectTeachers: [...byTeacher.entries()].filter(([id]) => tById.has(id)).map(([id, subjects]) => ({ ...this.person(tById.get(id)), subjects })),
      parents: (s.parents || []).map((p: any) => ({ _id: String(p._id), name: `${p.firstName || ''} ${p.lastName || ''}`.trim(), relationship: p.relationship, phone: p.phone, hasLogin: !!p.user, isPrimary: !!p.isPrimary })),
      admins: admins.map((u: any) => ({ _id: String(u._id), name: `${u.firstName || ''} ${u.lastName || ''}`.trim(), role: u.role })),
      office: office.map((r: any) => ({ role: r._id, count: r.n })),
    };
  }
}
