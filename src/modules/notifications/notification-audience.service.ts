import { ForbiddenException, Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { AudienceDto } from './dto/audience.dto';

const ACTIVE_STUDENT = { status: { $in: ['active', 'transferred_in'] } };
const TEACHER_ROLES = ['teacher', 'class_teacher'];
const STAFF_ROLES = ['principal', 'vice_principal', 'accountant', 'librarian', 'receptionist'];
/** Roles that may only message their own classes. */
const LIMITED_ROLES = ['teacher', 'class_teacher'];

export type Group = 'students' | 'parents' | 'teachers' | 'staff';

export interface ResolvedAudience {
  userIds: Types.ObjectId[];
  /** People reached in the app, per group (a person in two groups counts in both). */
  counts: Record<Group, number>;
  /** People who match but have no app login yet, so they can't see it. */
  noLogin: Record<'students' | 'parents' | 'teachers', number>;
  total: number;
  label: string;
}

export interface SenderScope {
  limited: boolean;
  classIds: string[];
  role?: string;
}

const oid = (v: any): Types.ObjectId | null => (v instanceof Types.ObjectId ? v : Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null);
const oids = (list?: any[]) => (list || []).map(oid).filter(Boolean) as Types.ObjectId[];
const nameOf = (d: any) => `${d?.firstName || ''} ${d?.lastName || ''}`.trim();

/**
 * Turns "who should get this" (groups, classes, hand-picked people, smart lists)
 * into the exact list of logins that will see it, with plain counts and a label.
 */
@Injectable()
export class NotificationAudienceService {
  constructor(private readonly tenantDb: TenantDatabaseService) {}

  private m(code: string, name: string) { return this.tenantDb.getTenantModel<any>(code, name); }

  // ───────────── who is sending, and what may they target ─────────────

  /** Teachers may only message their own classes (and those classes' students / parents). */
  async scope(code: string, user: any): Promise<SenderScope> {
    const role = user?.role;
    if (!LIMITED_ROLES.includes(role)) return { limited: false, classIds: [], role };
    const userId = oid(user?.sub || user?.id);
    const [Teacher, CTA] = await Promise.all([this.m(code, 'Teacher'), this.m(code, 'ClassTeacherAssignment')]);
    const t: any = userId ? await Teacher.findOne({ $or: [{ user: userId }, { email: user?.email }] }).select('classTeacherOf assignedClasses assignments').lean() : null;
    const ids = new Set<string>();
    if (t) {
      if (t.classTeacherOf) ids.add(String(t.classTeacherOf));
      (t.assignedClasses || []).forEach((c: any) => ids.add(String(c)));
      (t.assignments || []).forEach((a: any) => a?.class && ids.add(String(a.class)));
      const ctas = await CTA.find({ teacher: t._id, isActive: { $ne: false } }).select('class').lean();
      ctas.forEach((c: any) => ids.add(String(c.class)));
    }
    return { limited: true, classIds: [...ids], role };
  }

  /** Throws if a limited sender (teacher) targets anything outside their own classes. */
  async assertAllowed(code: string, user: any, a: AudienceDto): Promise<void> {
    const sc = await this.scope(code, user);
    if (!sc.limited) return;
    const deny = (why: string) => { throw new ForbiddenException(`Teachers can only send to their own classes. ${why}`); };
    if (a.everyone || a.groups?.length || a.smart) deny('Choose your class instead of the whole school.');
    if (a.people?.teachers?.length || a.people?.staff?.length || a.people?.users?.length) deny('Messages to teachers or office staff need the principal or office.');
    if (!sc.classIds.length) deny('You are not assigned to any class yet.');
    const mine = new Set(sc.classIds);
    for (const c of a.classes || []) if (!mine.has(String(c.classId))) deny('One of the classes is not yours.');
    if (a.classGroups?.includes('teachers')) deny('Messages to teachers need the principal or office.');
    const Student = await this.m(code, 'Student');
    if (a.people?.students?.length) {
      const outside = await Student.countDocuments({ _id: { $in: oids(a.people.students) }, currentClass: { $nin: oids(sc.classIds) } });
      if (outside) deny('Some students are not in your classes.');
    }
    if (a.people?.parents?.length) {
      const Parent = await this.m(code, 'Parent');
      const parents = await Parent.find({ _id: { $in: oids(a.people.parents) } }).select('_id children').lean();
      const kids = await Student.find({ currentClass: { $in: oids(sc.classIds) } }).select('_id parents').lean();
      const ok = new Set<string>();
      kids.forEach((k: any) => (k.parents || []).forEach((x: any) => ok.add(String(x))));
      const kidIds = new Set(kids.map((k: any) => String(k._id)));
      for (const par of parents as any[]) {
        if (!ok.has(String(par._id)) && !(par.children || []).some((c: any) => kidIds.has(String(c)))) deny('Some parents have no child in your classes.');
      }
    }
  }

  // ───────────── resolve ─────────────

  async resolve(code: string, a: AudienceDto = {}): Promise<ResolvedAudience> {
    const [User, Student, Parent, Teacher, CTA, Class] = await Promise.all(
      ['User', 'Student', 'Parent', 'Teacher', 'ClassTeacherAssignment', 'Class'].map(n => this.m(code, n)),
    );
    const sets: Record<Group, Set<string>> = { students: new Set(), parents: new Set(), teachers: new Set(), staff: new Set() };
    const missing = { students: new Set<string>(), parents: new Set<string>(), teachers: new Set<string>() };
    const labels: string[] = [];

    const addStudents = (docs: any[]) => docs.forEach(d => (d.user ? sets.students.add(String(d.user)) : missing.students.add(String(d._id))));
    const addParents = (docs: any[]) => docs.forEach(d => (d.user ? sets.parents.add(String(d.user)) : missing.parents.add(String(d._id))));
    const addTeachers = (docs: any[]) => docs.forEach(d => (d.user ? sets.teachers.add(String(d.user)) : missing.teachers.add(String(d._id))));
    const addUsers = (docs: any[]) => docs.forEach(u => {
      const r = u.role;
      const g: Group = r === 'student' ? 'students' : r === 'parent' ? 'parents' : TEACHER_ROLES.includes(r) ? 'teachers' : 'staff';
      sets[g].add(String(u._id));
    });
    const activeUser = { isActive: { $ne: false } };
    const parentsOf = async (studentDocs: any[]) => {
      const sIds = studentDocs.map(s => s._id);
      const pIds = studentDocs.flatMap(s => s.parents || []);
      if (!sIds.length && !pIds.length) return [];
      return Parent.find({ isActive: { $ne: false }, $or: [{ _id: { $in: pIds } }, { children: { $in: sIds } }] }).select('user').lean();
    };

    // 1. everyone
    if (a.everyone) {
      labels.push('Everyone');
      addUsers(await User.find({ ...activeUser, role: { $ne: 'platform_admin' } }).select('role').lean());
      addStudents(await Student.find({ ...ACTIVE_STUDENT, user: null }).select('_id user').lean());
      addParents(await Parent.find({ isActive: { $ne: false }, user: null }).select('_id user').lean());
      addTeachers(await Teacher.find({ isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected', 'inactive'] }, user: null }).select('_id user').lean());
    }

    // 2. whole-school groups
    const groupWords: Record<Group, string> = { students: 'students', parents: 'parents', teachers: 'teachers', staff: 'office staff' };
    if (!a.everyone && a.groups?.length) {
      labels.push(`All ${a.groups.map(g => groupWords[g]).join(', ')}`);
      if (a.groups.includes('students')) {
        addStudents(await Student.find(ACTIVE_STUDENT).select('_id user').lean());
        addUsers(await User.find({ ...activeUser, role: 'student' }).select('role').lean());
      }
      if (a.groups.includes('parents')) {
        addParents(await Parent.find({ isActive: { $ne: false } }).select('_id user').lean());
        addUsers(await User.find({ ...activeUser, role: 'parent' }).select('role').lean());
      }
      if (a.groups.includes('teachers')) {
        addTeachers(await Teacher.find({ isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected', 'inactive'] } }).select('_id user').lean());
        addUsers(await User.find({ ...activeUser, role: { $in: TEACHER_ROLES } }).select('role').lean());
      }
      if (a.groups.includes('staff')) addUsers(await User.find({ ...activeUser, role: { $in: STAFF_ROLES } }).select('role').lean());
    }

    // 3. classes (+ sections)
    if (a.classes?.length) {
      const who = a.classGroups?.length ? a.classGroups : ['students', 'parents'];
      const classIds = oids(a.classes.map(c => c.classId));
      const classDocs = await Class.find({ _id: { $in: classIds } }).select('name sections').lean();
      const names = new Map<string, string>(classDocs.map((c: any) => [String(c._id), c.name]));
      // section class teachers (set on the class itself)
      const sectionTeachers = classDocs.flatMap((c: any) => {
        const pick = a.classes!.find(k => String(k.classId) === String(c._id));
        return (c.sections || []).filter((s: any) => s?.classTeacher && (!pick?.sections?.length || pick.sections.includes(s.name))).map((s: any) => s.classTeacher);
      });
      const or = a.classes.map(c => ({
        currentClass: oid(c.classId),
        ...(c.sections?.length ? { currentSection: { $in: c.sections } } : {}),
      }));
      const studs = await Student.find({ ...ACTIVE_STUDENT, $or: or }).select('_id user parents').lean();
      if (who.includes('students')) addStudents(studs);
      if (who.includes('parents')) addParents(await parentsOf(studs));
      if (who.includes('teachers')) {
        const ctaQ: any = { class: { $in: classIds }, isActive: { $ne: false } };
        const cta = await CTA.find(ctaQ).select('teacher class section').lean();
        const wanted = cta.filter((x: any) => {
          const c = a.classes!.find(k => String(k.classId) === String(x.class));
          return !c?.sections?.length || !x.section || c.sections.includes(x.section);
        }).map((x: any) => x.teacher);
        addTeachers(await Teacher.find({
          isActive: { $ne: false },
          $or: [{ _id: { $in: [...wanted, ...sectionTeachers] } }, { classTeacherOf: { $in: classIds } }, { assignedClasses: { $in: classIds } }, { 'assignments.class': { $in: classIds } }],
        }).select('_id user').lean());
      }
      const whoWords = who.map(w => (w === 'students' ? 'students' : w === 'parents' ? 'parents' : 'teachers'));
      const classText = a.classes.map(c => `${names.get(String(c.classId)) || 'Class'}${c.sections?.length ? ' · ' + c.sections.join(', ') : ''}`).join(', ');
      labels.push(`${cap(whoWords.join(' & '))} of ${classText}`);
    }

    // 4. smart lists (from fees)
    if (a.smart) {
      const Fee = await this.m(code, 'Fee');
      const q: any = { status: { $in: ['pending', 'overdue', 'partial'] }, balanceAmount: { $gt: 0 } };
      if (a.smart === 'fee_late') q.dueDate = { $lt: new Date() };
      const ids = await Fee.distinct('student', q);
      const studs = await Student.find({ ...ACTIVE_STUDENT, _id: { $in: ids } }).select('_id user parents').lean();
      const who = a.smartGroups?.length ? a.smartGroups : ['parents'];
      if (who.includes('students')) addStudents(studs);
      if (who.includes('parents')) addParents(await parentsOf(studs));
      labels.push(`${cap(who.join(' & '))} of students with ${a.smart === 'fee_late' ? 'late' : 'unpaid'} fees (${studs.length})`);
    }

    // 5. hand-picked people
    const p = a.people || {};
    const picked = (p.students?.length || 0) + (p.parents?.length || 0) + (p.teachers?.length || 0) + (p.staff?.length || 0) + (p.users?.length || 0);
    if (picked) {
      const pickedNames: string[] = [];
      if (p.students?.length) {
        const studs = await Student.find({ _id: { $in: oids(p.students) } }).select('_id user parents firstName lastName').lean();
        addStudents(studs);
        if (a.includeParents) addParents(await parentsOf(studs));
        pickedNames.push(...studs.map(nameOf));
      }
      if (p.parents?.length) {
        const ps = await Parent.find({ _id: { $in: oids(p.parents) } }).select('_id user firstName lastName').lean();
        addParents(ps); pickedNames.push(...ps.map(nameOf));
      }
      if (p.teachers?.length) {
        const ts = await Teacher.find({ _id: { $in: oids(p.teachers) } }).select('_id user firstName lastName').lean();
        addTeachers(ts); pickedNames.push(...ts.map(nameOf));
      }
      if (p.staff?.length) {
        const us = await User.find({ _id: { $in: oids(p.staff) }, ...activeUser }).select('role firstName lastName').lean();
        addUsers(us); pickedNames.push(...us.map(nameOf));
      }
      if (p.users?.length) {
        const us = await User.find({ _id: { $in: oids(p.users) }, ...activeUser }).select('role firstName lastName').lean();
        addUsers(us); pickedNames.push(...us.map(nameOf));
      }
      labels.push(pickedNames.length <= 3
        ? pickedNames.filter(Boolean).join(', ') + (a.includeParents && p.students?.length ? ' (+ parents)' : '')
        : `${pickedNames.length} people${a.includeParents && p.students?.length ? ' + parents' : ''}`);
    }

    // people whose login was made on the Users page are linked by User.profile instead of .user
    const link = async (miss: Set<string>, into: Set<string>) => {
      if (!miss.size) return;
      const us = await User.find({ ...activeUser, profile: { $in: [...miss].map(x => new Types.ObjectId(x)) } }).select('_id profile').lean();
      us.forEach((u: any) => { into.add(String(u._id)); miss.delete(String(u.profile)); });
    };
    await link(missing.students, sets.students);
    await link(missing.parents, sets.parents);
    await link(missing.teachers, sets.teachers);

    const all = new Set<string>([...sets.students, ...sets.parents, ...sets.teachers, ...sets.staff]);
    // keep only real, active logins (a deleted user must not be counted)
    const valid = all.size
      ? new Set((await User.find({ _id: { $in: [...all].map(x => new Types.ObjectId(x)) }, ...activeUser }).select('_id').lean()).map((u: any) => String(u._id)))
      : new Set<string>();
    const count = (s: Set<string>) => [...s].filter(x => valid.has(x)).length;
    return {
      userIds: [...valid].map(x => new Types.ObjectId(x)),
      counts: { students: count(sets.students), parents: count(sets.parents), teachers: count(sets.teachers), staff: count(sets.staff) },
      noLogin: { students: missing.students.size, parents: missing.parents.size, teachers: missing.teachers.size },
      total: valid.size,
      label: labels.filter(Boolean).join(' · ') || 'Nobody yet',
    };
  }

  // ───────────── people picker ─────────────

  async people(code: string, user: any, q: { search?: string; kind?: string; classId?: string; limit?: number }) {
    const sc = await this.scope(code, user);
    const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 50);
    const kind = q.kind || 'all';
    const term = (q.search || '').trim();
    const rx = term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    const byName = rx ? { $or: [{ firstName: rx }, { lastName: rx }, { email: rx }, { phone: rx }] } : {};
    const [Student, Parent, Teacher, User, Class] = await Promise.all(['Student', 'Parent', 'Teacher', 'User', 'Class'].map(n => this.m(code, n)));
    const out: any[] = [];
    const classNames = new Map<string, string>((await Class.find({}).select('name').lean()).map((c: any) => [String(c._id), c.name]));

    const classFilter: any = {};
    if (q.classId && oid(q.classId)) classFilter.currentClass = oid(q.classId);
    if (sc.limited) classFilter.currentClass = q.classId && sc.classIds.includes(q.classId) ? oid(q.classId) : { $in: oids(sc.classIds) };

    if (kind === 'all' || kind === 'students') {
      const sq: any = { ...ACTIVE_STUDENT, ...classFilter, ...(rx ? { $or: [{ firstName: rx }, { lastName: rx }, { admissionNumber: rx }] } : {}) };
      const rows = await Student.find(sq).select('firstName lastName admissionNumber currentClass currentSection user parents').sort({ firstName: 1 }).limit(limit).lean();
      out.push(...rows.map((s: any) => ({
        kind: 'student', id: String(s._id), name: nameOf(s), hasLogin: !!s.user,
        detail: [classNames.get(String(s.currentClass)), s.currentSection, s.admissionNumber].filter(Boolean).join(' · '),
        parents: (s.parents || []).length,
      })));
    }
    if (kind === 'all' || kind === 'parents') {
      const or: any[] = [];
      if (classFilter.currentClass) {
        // only parents of students in the class(es)
        const kids = await Student.find({ ...ACTIVE_STUDENT, ...classFilter }).select('_id parents').lean();
        const base = { $or: [{ _id: { $in: kids.flatMap((k: any) => k.parents || []) } }, { children: { $in: kids.map((k: any) => k._id) } }] };
        or.push(base);
      }
      let nameQ: any = {};
      if (rx) {
        // a parent matches by their own name/phone, or by their child's name / admission no.
        const kids = await Student.find({ ...ACTIVE_STUDENT, ...classFilter, $or: [{ firstName: rx }, { lastName: rx }, { admissionNumber: rx }] }).select('_id parents').limit(300).lean();
        nameQ = { $or: [...(byName as any).$or, { _id: { $in: kids.flatMap((k: any) => k.parents || []) } }, { children: { $in: kids.map((k: any) => k._id) } }] };
      }
      const pq: any = { isActive: { $ne: false }, $and: [...or, ...(rx ? [nameQ] : [])] };
      if (!pq.$and.length) delete pq.$and;
      const rows = await Parent.find(pq).select('firstName lastName phone relationship user children').sort({ firstName: 1 }).limit(limit).lean();
      const ids = rows.map((r: any) => r._id);
      const kids = ids.length ? await Student.find({ $or: [{ parents: { $in: ids } }, { _id: { $in: rows.flatMap((r: any) => r.children || []) } }] }).select('firstName currentClass currentSection parents').lean() : [];
      out.push(...rows.map((p: any) => {
        const mine = kids.filter((k: any) => (k.parents || []).some((x: any) => String(x) === String(p._id)) || (p.children || []).some((c: any) => String(c) === String(k._id)));
        return {
          kind: 'parent', id: String(p._id), name: nameOf(p), hasLogin: !!p.user,
          detail: [p.relationship ? cap(p.relationship) : 'Parent',
            mine.length ? 'of ' + mine.slice(0, 2).map((k: any) => `${k.firstName} (${[classNames.get(String(k.currentClass)), k.currentSection].filter(Boolean).join(' ')})`).join(', ') : '',
            p.phone].filter(Boolean).join(' · '),
        };
      }));
    }
    if (!sc.limited && (kind === 'all' || kind === 'teachers')) {
      const tq: any = { isActive: { $ne: false }, status: { $nin: ['pending_approval', 'rejected'] }, ...(rx ? { $or: [{ firstName: rx }, { lastName: rx }, { email: rx }, { employeeId: rx }] } : {}) };
      if (q.classId && oid(q.classId)) tq.$and = [{ $or: [{ classTeacherOf: oid(q.classId) }, { assignedClasses: oid(q.classId) }, { 'assignments.class': oid(q.classId) }] }];
      const rows = await Teacher.find(tq).select('firstName lastName designation department user classTeacherOf').sort({ firstName: 1 }).limit(limit).lean();
      out.push(...rows.map((t: any) => ({
        kind: 'teacher', id: String(t._id), name: nameOf(t), hasLogin: !!t.user,
        detail: [t.designation || 'Teacher', t.department, t.classTeacherOf ? `Class teacher of ${classNames.get(String(t.classTeacherOf)) || ''}` : ''].filter(Boolean).join(' · '),
      })));
    }
    if (!sc.limited && (kind === 'all' || kind === 'staff') && !q.classId) {
      const rows = await User.find({ isActive: { $ne: false }, role: { $in: STAFF_ROLES }, ...byName }).select('firstName lastName role email').sort({ firstName: 1 }).limit(limit).lean();
      out.push(...rows.map((u: any) => ({ kind: 'staff', id: String(u._id), name: nameOf(u) || u.email, hasLogin: true, detail: cap(String(u.role || '').replace(/_/g, ' ')) })));
    }
    return { data: out.slice(0, kind === 'all' ? limit * 2 : limit), limited: sc.limited };
  }
}

function cap(s: string) { return s ? s[0].toUpperCase() + s.slice(1) : s; }
