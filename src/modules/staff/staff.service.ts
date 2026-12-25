import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { STAFF_CATEGORIES } from '../../database/schemas/staff-member.schema';

/** Built-in user roles (the `role` field is limited to these). Custom roles live in `roleCode`. */
const ENUM_ROLES = ['principal', 'vice_principal', 'teacher', 'class_teacher', 'parent', 'student', 'accountant', 'librarian', 'receptionist'];
/** Roles that belong to someone other than school staff, or are handled on the Teachers screen. */
const NOT_STAFF_ROLES = ['parent', 'student', 'platform_admin'];
const TEACHING_ROLES = ['teacher', 'class_teacher', 'subject_teacher'];
const MANAGEMENT_ROLES = ['principal', 'vice_principal', 'school_admin', 'admin'];

export interface Caller { code: string; userId: string; permissions: string[] }

@Injectable()
export class StaffService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private async m<T = any>(code: string, name: string): Promise<Model<T>> {
    if (!code) throw new BadRequestException('This is only available inside a school.');
    return this.tenants.getTenantModel<T>(code, name);
  }
  private oid(v: any): Types.ObjectId | null { return v && Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : null; }
  private name(x: any): string { return `${x?.firstName || ''} ${x?.lastName || ''}`.trim(); }
  private rx(t: string) { return new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }

  /** Roles the school has, with what each one allows, for the "access" pickers. */
  async roles(code: string) {
    const [Role, User] = await Promise.all([this.m(code, 'Role'), this.m(code, 'User')]);
    const [roles, counts] = await Promise.all([
      Role.find({ isActive: { $ne: false } }).select('name code description permissions isSystemRole').sort({ isSystemRole: -1, name: 1 }).lean(),
      User.aggregate([{ $match: { isActive: { $ne: false } } }, { $group: { _id: { $ifNull: ['$roleCode', '$role'] }, n: { $sum: 1 } } }]),
    ]);
    const n = new Map(counts.map((c: any) => [c._id, c.n]));
    return (roles as any[]).filter(r => !NOT_STAFF_ROLES.includes(r.code)).map(r => ({
      code: r.code, name: r.name, description: r.description || '', permissions: r.permissions || [], isSystemRole: !!r.isSystemRole,
      teaching: TEACHING_ROLES.includes(r.code), people: n.get(r.code) || 0,
    }));
  }

  private categoryOfRole(role: string, roleCode?: string): 'management' | 'office' | 'support' {
    const c = roleCode || role;
    return MANAGEMENT_ROLES.includes(c) || MANAGEMENT_ROLES.includes(role) ? 'management' : 'office';
  }

  /**
   * Everyone who works at the school, in one list:
   * staff records, teachers, and older app accounts for office roles that have no staff record yet.
   */
  async list(code: string, q: { search?: string; category?: string; status?: string; login?: string; page?: number; limit?: number }) {
    const [Staff, Teacher, User, Role] = await Promise.all([this.m(code, 'StaffMember'), this.m(code, 'Teacher'), this.m(code, 'User'), this.m(code, 'Role')]);
    const status = q.status || 'active';
    const act = (on: boolean) => (status === 'all' ? true : status === 'active' ? on : !on);
    const [staff, teachers, users, roles] = await Promise.all([
      Staff.find({}).lean(),
      Teacher.find({ status: { $nin: ['pending_approval', 'rejected'] } }).select('firstName lastName email phone photo designation department isActive status user joiningDate classTeacherOf').lean(),
      User.find({ role: { $nin: NOT_STAFF_ROLES } }).select('firstName lastName email phone avatar role roleCode isActive lastLogin').lean(),
      Role.find({}).select('code name permissions').lean(),
    ]);
    const roleBy = new Map((roles as any[]).map(r => [r.code, r]));
    const userById = new Map((users as any[]).map(u => [String(u._id), u]));
    const linked = new Set<string>();
    for (const s of staff as any[]) if (s.user) linked.add(String(s.user));
    for (const t of teachers as any[]) if (t.user) linked.add(String(t.user));
    const teacherEmails = new Set((teachers as any[]).map(t => (t.email || '').toLowerCase()).filter(Boolean));

    const login = (u: any) => {
      if (!u) return null;
      const code = u.roleCode || u.role;
      const r: any = roleBy.get(code) || roleBy.get(u.role);
      return { userId: String(u._id), email: u.email, role: u.role, roleCode: code, roleName: r?.name || code, permissions: r?.permissions || [], isActive: u.isActive !== false, lastLogin: u.lastLogin || null };
    };
    const rows: any[] = [];
    for (const s of staff as any[]) {
      const u = s.user ? userById.get(String(s.user)) : null;
      rows.push({ kind: 'staff', _id: String(s._id), name: this.name(s), firstName: s.firstName, lastName: s.lastName, phone: s.phone, email: s.email, photo: s.photo, gender: s.gender,
        category: s.category, designation: s.designation, department: s.department, joiningDate: s.joiningDate, notes: s.notes, isActive: s.isActive !== false, login: login(u), createdAt: s.createdAt });
    }
    for (const t of teachers as any[]) {
      const u = t.user ? userById.get(String(t.user)) : (users as any[]).find(x => x.email && x.email.toLowerCase() === (t.email || '').toLowerCase());
      rows.push({ kind: 'teacher', _id: String(t._id), name: this.name(t), firstName: t.firstName, lastName: t.lastName, phone: t.phone, email: t.email, photo: t.photo,
        category: 'teaching', designation: t.designation || 'Teacher', department: t.department, joiningDate: t.joiningDate, isActive: t.isActive !== false && t.status !== 'inactive', login: login(u), isClassTeacher: !!t.classTeacherOf });
      if (u) linked.add(String(u._id));
    }
    for (const u of users as any[]) {
      if (linked.has(String(u._id))) continue;
      if (TEACHING_ROLES.includes(u.role) || TEACHING_ROLES.includes(u.roleCode) || teacherEmails.has((u.email || '').toLowerCase())) continue;
      rows.push({ kind: 'account', _id: String(u._id), name: this.name(u), firstName: u.firstName, lastName: u.lastName, phone: u.phone, email: u.email, photo: u.avatar,
        category: this.categoryOfRole(u.role, u.roleCode), designation: (roleBy.get(u.roleCode || u.role) as any)?.name || u.role, isActive: u.isActive !== false, login: login(u) });
    }

    let list = rows.filter(r => act(r.isActive));
    const terms = (q.search || '').trim().split(/\s+/).filter(Boolean).slice(0, 5).map(t => this.rx(t));
    if (terms.length) list = list.filter(r => terms.every(t => [r.firstName, r.lastName, r.email, r.phone, r.designation, r.department, r.login?.roleName].some(v => v && t.test(String(v)))));
    const facets = {
      all: list.length, management: list.filter(r => r.category === 'management').length, teaching: list.filter(r => r.category === 'teaching').length,
      office: list.filter(r => r.category === 'office').length, support: list.filter(r => r.category === 'support').length, noLogin: list.filter(r => !r.login).length,
    };
    if (q.category && ['management', 'teaching', 'office', 'support'].includes(q.category)) list = list.filter(r => r.category === q.category);
    if (q.login === 'no') list = list.filter(r => !r.login);
    if (q.login === 'yes') list = list.filter(r => !!r.login);
    const order: Record<string, number> = { management: 0, office: 1, teaching: 2, support: 3 };
    list.sort((a, b) => (order[a.category] - order[b.category]) || a.name.localeCompare(b.name));
    const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 200), page = Math.max(Number(q.page) || 1, 1);
    return { data: list.slice((page - 1) * limit, page * limit), total: list.length, page, limit, totalPages: Math.max(1, Math.ceil(list.length / limit)), facets };
  }

  // ── access rules ──

  /** A person may only hand out access they have themselves. */
  private async assertCanGrant(caller: Caller, roleCode: string) {
    const Role = await this.m(caller.code, 'Role');
    const role: any = await Role.findOne({ code: roleCode, isActive: { $ne: false } }).lean();
    if (!role) throw new BadRequestException('That role does not exist. Pick one from the list.');
    if (NOT_STAFF_ROLES.includes(roleCode)) throw new BadRequestException('Parents and students get their app access from their own pages.');
    if (this.isRoleManager(caller)) return role;
    const missing = (role.permissions || []).filter((p: string) => !caller.permissions.includes(p));
    if (missing.length) throw new ForbiddenException(`You can’t give the “${role.name}” role because it can do things you can’t (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}).`);
    return role;
  }
  /** Someone who can edit roles could give themselves anything anyway, so they may hand out any role. */
  private isRoleManager(c: Caller) { return c.permissions.includes('*') || c.permissions.includes('role:update'); }
  /** true when the caller already has every permission of this role (unknown roles: nothing to compare) */
  private async covers(caller: Caller, roleCode: string): Promise<boolean> {
    if (this.isRoleManager(caller)) return true;
    const role: any = await (await this.m(caller.code, 'Role')).findOne({ code: roleCode }).lean();
    return (role?.permissions || []).every((p: string) => caller.permissions.includes(p));
  }
  private baseRole(roleCode: string) { return ENUM_ROLES.includes(roleCode) ? roleCode : 'receptionist'; }

  private async createLogin(caller: Caller, p: { firstName: string; lastName: string; phone?: string; email: string; password: string; roleCode: string }) {
    await this.assertCanGrant(caller, p.roleCode);
    const User = await this.m(caller.code, 'User');
    const email = p.email.trim().toLowerCase();
    if (await User.findOne({ email }).lean()) throw new ConflictException('Someone already uses this email to sign in.');
    const u: any = await User.create({
      firstName: p.firstName, lastName: p.lastName || '-', email, phone: p.phone, password: await bcrypt.hash(p.password, 10),
      role: this.baseRole(p.roleCode), roleCode: ENUM_ROLES.includes(p.roleCode) ? undefined : p.roleCode, isActive: true, permissions: [], mustChangePassword: true,
    });
    return u;
  }

  // ── staff records ──

  async create(caller: Caller, b: any) {
    if (!STAFF_CATEGORIES.includes(b.category)) throw new BadRequestException('Pick management, office or support.');
    const Staff = await this.m(caller.code, 'StaffMember');
    let user: any = null;
    if (b.login) user = await this.createLogin(caller, { firstName: b.firstName, lastName: b.lastName, phone: b.phone, email: b.login.email || b.email, password: b.login.password, roleCode: b.login.roleCode });
    const s: any = await Staff.create({
      firstName: b.firstName, lastName: b.lastName || '', phone: b.phone, email: (b.email || b.login?.email || '').toLowerCase() || undefined, gender: b.gender,
      category: b.category, designation: b.designation, department: b.department, joiningDate: b.joiningDate ? new Date(b.joiningDate) : undefined, notes: b.notes,
      user: user?._id, isActive: true, createdBy: this.oid(caller.userId) || undefined,
    });
    return { _id: String(s._id), login: !!user };
  }

  async update(caller: Caller, id: string, b: any) {
    const Staff = await this.m(caller.code, 'StaffMember');
    const s: any = await Staff.findById(this.oid(id));
    if (!s) throw new NotFoundException('Staff member not found');
    for (const k of ['firstName', 'lastName', 'phone', 'email', 'gender', 'category', 'designation', 'department', 'notes'] as const) if (b[k] !== undefined) s[k] = b[k];
    if (b.joiningDate !== undefined) s.joiningDate = b.joiningDate ? new Date(b.joiningDate) : undefined;
    if (b.isActive !== undefined) {
      s.isActive = !!b.isActive;
      if (!s.isActive && s.user) await (await this.m(caller.code, 'User')).updateOne({ _id: s.user }, { $set: { isActive: false } });
    }
    if (b.category && !STAFF_CATEGORIES.includes(b.category)) throw new BadRequestException('Pick management, office or support.');
    await s.save();
    return { _id: String(s._id) };
  }

  /** Give a staff member (or an older account) app access, or change / pause it. */
  async setLogin(caller: Caller, kind: string, id: string, b: { roleCode?: string; email?: string; password?: string; isActive?: boolean }) {
    const [Staff, User] = await Promise.all([this.m(caller.code, 'StaffMember'), this.m(caller.code, 'User')]);
    let userId: any = null; let staff: any = null;
    if (kind === 'staff') {
      staff = await Staff.findById(this.oid(id)); if (!staff) throw new NotFoundException('Staff member not found');
      userId = staff.user;
    } else if (kind === 'account') userId = this.oid(id);
    else throw new BadRequestException('Teachers’ app access is managed on the Teachers screen.');

    if (!userId) {
      if (!b.email || !b.password || !b.roleCode) throw new BadRequestException('Email, a password and a role are needed to give app access.');
      const u = await this.createLogin(caller, { firstName: staff.firstName, lastName: staff.lastName, phone: staff.phone, email: b.email, password: b.password, roleCode: b.roleCode });
      staff.user = u._id; if (!staff.email) staff.email = u.email; await staff.save();
      return { userId: String(u._id), created: true };
    }
    const u: any = await User.findById(userId);
    if (!u) throw new NotFoundException('App account not found');
    if (String(u._id) === caller.userId && (b.isActive === false || b.roleCode)) throw new BadRequestException('You can’t change or pause your own access.');
    // changing someone who has more access than you is not allowed either
    const current = u.roleCode || u.role;
    if ((b.roleCode || b.isActive !== undefined || b.password) && !(await this.covers(caller, current))) throw new ForbiddenException('This person has more access than you, so you can’t change their access.');
    if (b.roleCode) { await this.assertCanGrant(caller, b.roleCode); u.role = this.baseRole(b.roleCode); u.roleCode = ENUM_ROLES.includes(b.roleCode) ? undefined : b.roleCode; }
    if (b.isActive !== undefined) u.isActive = !!b.isActive;
    if (b.password) { u.password = await bcrypt.hash(b.password, 10); u.mustChangePassword = true; }
    await u.save();
    return { userId: String(u._id), created: false };
  }
}
