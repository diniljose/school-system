import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { PASSWORD_HINT, PASSWORD_RULE } from '../app-access/app-access.service';

/** Built-in values of User.role. Any other role code is stored in User.roleCode. */
const ENUM_ROLES = ['principal', 'vice_principal', 'teacher', 'class_teacher', 'parent', 'student', 'accountant', 'librarian', 'receptionist'];
/** Roles a teacher can't be given from the teacher form. */
const NOT_FOR_TEACHERS = ['parent', 'student', 'platform_admin', 'principal', 'vice_principal', 'school_admin', 'admin'];
const TEACHING = ['class_teacher', 'subject_teacher', 'teacher'];
/** When someone has several roles, the first one found here becomes their main role. */
const MAIN_ORDER = ['class_teacher', 'teacher', 'subject_teacher'];

/** Starting lists for the teacher form. The school can add its own; anything already used by a teacher shows too. */
export const DEFAULT_DESIGNATIONS = [
  'Assistant Teacher', 'Teacher', 'Senior Teacher', 'Head of Department', 'Coordinator',
  'Primary Teacher (PRT)', 'Trained Graduate Teacher (TGT)', 'Post Graduate Teacher (PGT)',
  'Special Educator', 'Physical Education Teacher',
];
export const DEFAULT_QUALIFICATIONS = [
  'B.Ed', 'M.Ed', 'D.El.Ed', 'B.A', 'M.A', 'B.Sc', 'M.Sc', 'B.Com', 'M.Com',
  'BCA', 'MCA', 'B.Tech', 'M.Tech', 'MBA', 'M.Phil', 'Ph.D',
];

export const MIN_TEACHER_AGE = 18;
export const MAX_TEACHER_AGE = 80;

export interface TeacherCaller { code: string; school?: string; userId?: string; permissions: string[] }

@Injectable()
export class TeacherAccessService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private async m<T = any>(code: string, name: string): Promise<Model<T>> {
    if (!code) throw new BadRequestException('This is only available inside a school.');
    return this.tenants.getTenantModel<T>(code, name);
  }
  private oid(v: string): Types.ObjectId {
    if (!v || !Types.ObjectId.isValid(v)) throw new BadRequestException('That ID is not valid.');
    return new Types.ObjectId(v);
  }
  private clean(v: any): string { return String(v ?? '').replace(/\s+/g, ' ').trim(); }
  private uniq(list: string[]): string[] {
    const seen = new Set<string>(); const out: string[] = [];
    for (const x of list.map(v => this.clean(v)).filter(Boolean)) { const k = x.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(x); } }
    return out;
  }

  // ── lists for the form ──

  /** Roles, designations and qualifications the teacher form can pick from (all from this school's data). */
  async options(code: string) {
    const [Role, Teacher, Settings] = await Promise.all([this.m(code, 'Role'), this.m(code, 'Teacher'), this.m(code, 'Settings')]);
    const [roles, desig, quals, settings] = await Promise.all([
      Role.find({ isActive: { $ne: false }, code: { $nin: NOT_FOR_TEACHERS } }).select('name code description permissions').lean(),
      Teacher.distinct('designation', { designation: { $nin: [null, ''] } }),
      Teacher.distinct('qualifications.degree', { 'qualifications.degree': { $nin: [null, ''] } }),
      Settings.findOne({}).select('teacherQualifications teacherDesignations').lean(),
    ]);
    const rank = (c: string) => { const i = TEACHING.indexOf(c); return i < 0 ? 9 : i; };
    return {
      roles: (roles as any[]).sort((a, b) => rank(a.code) - rank(b.code) || String(a.name).localeCompare(b.name))
        .map(r => ({ code: r.code, name: r.name, description: r.description || '', teaching: TEACHING.includes(r.code), permissions: (r.permissions || []).length })),
      designations: this.uniq([...DEFAULT_DESIGNATIONS, ...((settings as any)?.teacherDesignations || []), ...(desig as string[])]),
      qualifications: this.uniq([...DEFAULT_QUALIFICATIONS, ...((settings as any)?.teacherQualifications || []), ...(quals as string[]).filter(q => q !== 'N/A')]),
      age: { min: MIN_TEACHER_AGE, max: MAX_TEACHER_AGE },
    };
  }

  /** Add a qualification or designation the school uses, so it shows in the list next time. */
  async addOption(c: TeacherCaller, kind: string, name: string) {
    const value = this.clean(name);
    if (!['qualification', 'designation'].includes(kind)) throw new BadRequestException('Pick qualification or designation.');
    if (value.length < 2 || value.length > 60) throw new BadRequestException('Use 2 to 60 characters.');
    if (!/[A-Za-z]/.test(value)) throw new BadRequestException('Use letters, for example “M.Ed” or “Senior Teacher”.');
    const field = kind === 'qualification' ? 'teacherQualifications' : 'teacherDesignations';
    const current = await this.options(c.code);
    const list: string[] = kind === 'qualification' ? current.qualifications : current.designations;
    const same = list.find(x => x.toLowerCase() === value.toLowerCase());
    if (same) return { value: same, added: false };
    const Settings = await this.m(c.code, 'Settings');
    const filter: any = c.school && Types.ObjectId.isValid(c.school) ? { school: new Types.ObjectId(c.school) } : {};
    const exists = await Settings.findOne(filter).select('_id').lean();
    if (exists) await Settings.updateOne({ _id: (exists as any)._id }, { $addToSet: { [field]: value } });
    else if (filter.school) await Settings.create({ school: filter.school, [field]: [value] });
    else throw new BadRequestException('This school has no settings yet.');
    return { value, added: true };
  }

  // ── checks used when a teacher is saved ──

  /** Date of birth and joining date must make sense. Throws a plain message if not. */
  checkDates(dob?: string | Date | null, joining?: string | Date | null, now = new Date()) {
    const day = (v: any) => { const d = new Date(v); return isNaN(+d) ? null : d; };
    const b = dob ? day(dob) : null;
    if (dob && !b) throw new BadRequestException('Date of birth is not a real date.');
    if (b) {
      if (b > now) throw new BadRequestException('Date of birth can’t be in the future.');
      const age = this.ageOn(b, now);
      if (age < MIN_TEACHER_AGE) throw new BadRequestException(`A teacher must be at least ${MIN_TEACHER_AGE} years old. Check the date of birth.`);
      if (age > MAX_TEACHER_AGE) throw new BadRequestException(`That makes them older than ${MAX_TEACHER_AGE}. Check the date of birth.`);
    }
    const j = joining ? day(joining) : null;
    if (joining && !j) throw new BadRequestException('Joining date is not a real date.');
    if (j) {
      const limit = new Date(now); limit.setFullYear(limit.getFullYear() + 1);
      if (j > limit) throw new BadRequestException('Joining date can’t be more than a year from today.');
      if (b && this.ageOn(b, j) < MIN_TEACHER_AGE) throw new BadRequestException(`They would be under ${MIN_TEACHER_AGE} on the joining date. Check both dates.`);
    }
  }
  private ageOn(b: Date, on: Date): number {
    let a = on.getFullYear() - b.getFullYear();
    if (on.getMonth() < b.getMonth() || (on.getMonth() === b.getMonth() && on.getDate() < b.getDate())) a--;
    return a;
  }

  /**
   * Turn the roles picked on the form into the main role + the others.
   * Each role must exist in this school, and the person saving must already be able to do what it allows.
   */
  async resolveRoles(c: TeacherCaller, picked: string[] | undefined, single?: string) {
    const list = this.uniq([...(picked || []), ...(single ? [single] : [])]);
    if (!list.length) return null;
    const Role = await this.m(c.code, 'Role');
    const found: any[] = await Role.find({ code: { $in: list }, isActive: { $ne: false } }).select('code name permissions').lean();
    const missing = list.filter(x => !found.some(r => r.code === x));
    if (missing.length) throw new BadRequestException(`This school has no role called “${missing[0]}”. Pick roles from the list.`);
    const bad = list.find(x => NOT_FOR_TEACHERS.includes(x));
    if (bad) throw new BadRequestException('That role is not for teachers. Pick a teaching or office role.');
    if (!this.isRoleManager(c)) {
      for (const r of found) {
        const extra = (r.permissions || []).filter((p: string) => !c.permissions.includes(p));
        if (extra.length) throw new ForbiddenException(`You can’t give the “${r.name}” role because it can do things you can’t.`);
      }
    }
    const main = MAIN_ORDER.find(x => list.includes(x)) || list[0];
    return { main, all: [main, ...list.filter(x => x !== main)], names: found.map(r => r.name) };
  }
  private isRoleManager(c: TeacherCaller) { return c.permissions.includes('*') || c.permissions.includes('role:update'); }
  private userRoleFields(roles: { main: string; all: string[] }) {
    const isEnum = ENUM_ROLES.includes(roles.main);
    return {
      role: isEnum ? roles.main : 'teacher',
      roleCode: isEnum ? undefined : roles.main,
      extraRoleCodes: roles.all.filter(x => x !== roles.main),
    };
  }

  /** Before a new teacher is saved with a login: make sure the login will work, so nothing half-saves. */
  async precheckLogin(code: string, b: { email?: string; password?: string } | undefined, fallbackEmail?: string) {
    if (!b) return null;
    const email = this.clean(b.email || fallbackEmail).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Add an email to sign in with.');
    if (!b.password || !PASSWORD_RULE.test(b.password)) throw new BadRequestException(PASSWORD_HINT);
    if (await (await this.m(code, 'User')).exists({ email })) throw new ConflictException('Someone already uses this email to sign in. Use a different email.');
    return email;
  }

  // ── a teacher's app login ──

  private view(u: any) {
    return u ? { userId: String(u._id), email: u.email, isActive: u.isActive !== false, lastLogin: u.lastLogin || null, mustChangePassword: !!u.mustChangePassword } : null;
  }

  async getLogin(code: string, id: string) {
    const T = await this.m(code, 'Teacher');
    const t: any = await T.findById(this.oid(id)).select('user email').lean();
    if (!t) throw new NotFoundException('Teacher not found');
    const u: any = t.user ? await (await this.m(code, 'User')).findById(t.user).select('email isActive lastLogin mustChangePassword role roleCode extraRoleCodes').lean() : null;
    // roles their sign-in already has (used to fill the form for teachers saved before roles were kept on the teacher)
    const roles = u ? [...new Set([u.roleCode || u.role, ...(u.extraRoleCodes || [])].filter(Boolean))] : [];
    return { login: this.view(u), suggestedEmail: t.email || '', roles };
  }

  /** Give app access (email + starting password the first time), reset the password, or pause / resume. */
  async setLogin(c: TeacherCaller, id: string, b: { email?: string; password?: string; isActive?: boolean }) {
    if (b.password !== undefined && b.password !== '' && !PASSWORD_RULE.test(b.password)) throw new BadRequestException(PASSWORD_HINT);
    const [T, User] = await Promise.all([this.m(c.code, 'Teacher'), this.m(c.code, 'User')]);
    const t: any = await T.findById(this.oid(id));
    if (!t) throw new NotFoundException('Teacher not found');
    let u: any = t.user ? await User.findById(t.user) : null;

    if (!u) {
      if (b.isActive === false) throw new BadRequestException('They don’t have app access yet.');
      if (t.isActive === false) throw new BadRequestException('This teacher is marked as no longer working here.');
      const email = await this.precheckLogin(c.code, { email: b.email, password: b.password }, t.email);
      u = await this.createUser(c, t, email as string, b.password as string);
      return { created: true, login: this.view(u) };
    }

    if (String(u._id) === c.userId && b.isActive === false) throw new BadRequestException('You can’t pause your own access.');
    if (b.email !== undefined) {
      const email = this.clean(b.email).toLowerCase();
      if (email && email !== u.email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('That email doesn’t look right.');
        if (await User.exists({ email, _id: { $ne: u._id } })) throw new ConflictException('Someone already uses this email to sign in. Use a different email.');
        u.email = email;
      }
    }
    if (b.password) { u.password = await bcrypt.hash(b.password, 10); u.mustChangePassword = true; }
    if (b.isActive !== undefined) u.isActive = !!b.isActive;
    if (!u.profile) { u.profile = t._id; u.profileModel = 'Teacher'; }
    await u.save();
    return { created: false, login: this.view(u) };
  }

  /** Creates the sign-in account for a teacher record, with the teacher's roles, and links both ways. */
  async createUser(c: TeacherCaller, t: any, email: string, password: string) {
    const User = await this.m(c.code, 'User');
    const codes: string[] = t.roleCodes?.length ? t.roleCodes : [t.roleCode || 'teacher'];
    const roles = await this.resolveRoles(c, codes) || { main: 'teacher', all: ['teacher'] };
    const u: any = await User.create({
      firstName: t.firstName, lastName: t.lastName || '-', email, phone: t.phone,
      password: await bcrypt.hash(password, 10), permissions: [], isActive: true, mustChangePassword: true,
      school: t.school, profile: t._id, profileModel: 'Teacher', ...this.cleanFields(this.userRoleFields(roles)),
    });
    await (await this.m(c.code, 'Teacher')).updateOne({ _id: t._id }, { $set: { user: u._id, ...(t.email ? {} : { email }) } });
    return u;
  }

  private cleanFields(f: any) { const o: any = { ...f }; if (o.roleCode === undefined) delete o.roleCode; return o; }

  /** After a teacher's roles change, their app login gets the same roles. */
  async syncUserRoles(code: string, t: any, roles: { main: string; all: string[] }) {
    if (!t?.user) return;
    const f: any = this.userRoleFields(roles);
    const update: any = { $set: { role: f.role, extraRoleCodes: f.extraRoleCodes } };
    if (f.roleCode) update.$set.roleCode = f.roleCode; else update.$unset = { roleCode: 1 };
    await (await this.m(code, 'User')).updateOne({ _id: t.user }, update);
  }

  /** A teacher marked as gone can no longer sign in. */
  async pauseLogin(code: string, t: any) {
    if (t?.user) await (await this.m(code, 'User')).updateOne({ _id: t.user }, { $set: { isActive: false } });
  }
}
