import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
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
    for (const c of classes as any[]) for (const s of c.sections || []) {
      const k = `${c._id}|${s.name}`;
      if (!ct.has(k) && s.classTeacher && tById.has(String(s.classTeacher))) ct.set(k, { teacherId: String(s.classTeacher) });
    }
    for (const t of teachers as any[]) {
      if (!t.classTeacherOf) continue;
      const k = `${t.classTeacherOf}|${t.classTeacherSection || ''}`;
      if (!ct.has(k) && classById.has(String(t.classTeacherOf))) ct.set(k, { teacherId: String(t._id) });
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

  /** Active students per class+section (with boys/girls). */
  private async studentCounts(code: string) {
    const Student = await this.m(code, 'Student');
    const rows = await Student.aggregate([
      { $match: { status: 'active' } },
      { $group: { _id: { c: '$currentClass', s: { $ifNull: ['$currentSection', ''] }, g: '$gender' }, n: { $sum: 1 }, parents: { $sum: { $size: { $ifNull: ['$parents', []] } } } } },
    ]);
    const map = new Map<string, { students: number; boys: number; girls: number; parents: number }>();
    let noClass = 0;
    for (const r of rows) {
      if (!r._id.c) { noClass += r.n; continue; }
      const k = `${r._id.c}|${r._id.s || ''}`;
      const v = map.get(k) || { students: 0, boys: 0, girls: 0, parents: 0 };
      v.students += r.n; v.parents += r.parents || 0;
      if (r._id.g === 'male') v.boys += r.n; else if (r._id.g === 'female') v.girls += r.n;
      map.set(k, v);
    }
    return { map, noClass };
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
      this.assignments(code, year), this.studentCounts(code), this.m(code, 'Subject'), this.staffCounts(code),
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
    return { academicYear: year ? { _id: String(year._id), name: year.name } : null, totals, staff, subjects: subjects.map((s: any) => ({ _id: String(s._id), name: s.name, code: s.code })), classes: out };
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
  async setSubjectTeacher(code: string, classId: string, sectionKey: string, subjectId: string, teacherId: string | null, yearId?: string) {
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
    // the subject belongs to the class from now on
    await Class.updateOne({ _id: cls._id }, { $addToSet: { subjects: subject._id } });
    await this.recordTeaching(code, cls._id, section, subject._id, before, teacher?._id || null).catch(() => undefined);
    return { classId: cid, section, subject: { _id: sid, name: subject.name }, teacher: teacher ? this.person(teacher) : null };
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
    if (newTeacher && !open.some(o => String(o.teacher) === String(newTeacher))) await H.create({ ...key, teacher: newTeacher, from: now, to: null });
  }

  // ───────────────────────── teachers ─────────────────────────

  async teachersOverview(code: string, q: { page?: number; limit?: number; search?: string; department?: string; subjectId?: string; classId?: string; role?: string; status?: string; sortBy?: string; sortOrder?: string; academicYearId?: string }) {
    const year = await this.resolveYear(code, q.academicYearId);
    const Teacher = await this.m(code, 'Teacher');
    const Subject = await this.m(code, 'Subject');
    const [{ classById, ct, subj }, counts, subjects] = await Promise.all([
      this.assignments(code, year), this.studentCounts(code), Subject.find({}).select('name code').lean(),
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
    return { data: list.slice((page - 1) * limit, page * limit), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), facets, academicYear: year ? { _id: String(year._id), name: year.name } : null };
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
