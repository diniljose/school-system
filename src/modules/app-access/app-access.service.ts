import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { TenantDatabaseService } from '../../database/tenant-database.service';

export type FamilyKind = 'student' | 'parent';
/** at least 8 characters, with a letter and a number (same rule as staff) */
export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
export const PASSWORD_HINT = 'Password needs at least 8 characters with a letter and a number';

/** Easy to read out loud: no 0/O, 1/l/I. Always has letters and numbers. */
export function makeStartingPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ', digits = '23456789';
  const pick = (s: string) => s[randomInt(s.length)];
  const part = () => pick(letters) + pick(letters) + pick(digits) + pick(letters);
  return `${part()}-${part()}-${pick(digits)}${pick(digits)}`;
}

/**
 * App sign-in for students and parents: give access, reset the password, pause it.
 * The account is a User in the school's database linked both ways (User.profile ↔ Student/Parent.user),
 * which is what lets a student or parent see only their own family's data.
 */
@Injectable()
export class AppAccessService {
  constructor(private readonly tenants: TenantDatabaseService) {}

  private async m<T = any>(code: string, name: string): Promise<Model<T>> {
    if (!code) throw new BadRequestException('This is only available inside a school.');
    return this.tenants.getTenantModel<T>(code, name);
  }
  private oid(v: string): Types.ObjectId {
    if (!v || !Types.ObjectId.isValid(v)) throw new BadRequestException('That ID is not valid.');
    return new Types.ObjectId(v);
  }
  private model(kind: string): 'Student' | 'Parent' {
    if (kind === 'student') return 'Student';
    if (kind === 'parent') return 'Parent';
    throw new BadRequestException('Pick student or parent.');
  }
  private personEmail(kind: FamilyKind, p: any): string {
    return String((kind === 'student' ? p?.contact?.email || p?.email : p?.email) || '').trim().toLowerCase();
  }
  private view(u: any) {
    return u ? { userId: String(u._id), email: u.email, isActive: u.isActive !== false, lastLogin: u.lastLogin || null, mustChangePassword: !!u.mustChangePassword } : null;
  }

  private async person(code: string, kind: FamilyKind, id: string) {
    const M = await this.m(code, this.model(kind));
    const p: any = await M.findById(this.oid(id)).lean();
    if (!p) throw new NotFoundException(kind === 'student' ? 'Student not found' : 'Parent not found');
    return p;
  }

  /** Used before saving a new student or parent with a login, so nothing half-saves. */
  async precheck(code: string, b: { email?: string; password?: string }, fallbackEmail?: string) {
    const email = String(b.email || fallbackEmail || '').trim().toLowerCase();
    if (!email) throw new BadRequestException('Add an email to sign in with.');
    if (!b.password || !PASSWORD_RULE.test(b.password)) throw new BadRequestException(PASSWORD_HINT);
    if (await (await this.m(code, 'User')).exists({ email })) throw new ConflictException('Someone already uses this email to sign in. Use a different email.');
    return email;
  }

  /** What the screen shows: their login if any, and the email we would suggest. */
  async get(code: string, kind: FamilyKind, id: string) {
    const p = await this.person(code, kind, id);
    const User = await this.m(code, 'User');
    const u: any = p.user ? await User.findById(p.user).select('email isActive lastLogin mustChangePassword').lean() : null;
    return { login: this.view(u), suggestedEmail: this.personEmail(kind, p) };
  }

  /** Logins for many people at once (lists show "can sign in" / "paused"). */
  async many(code: string, kind: FamilyKind, ids: string[]) {
    const M = await this.m(code, this.model(kind));
    const rows: any[] = await M.find({ _id: { $in: ids.filter(i => Types.ObjectId.isValid(i)).map(i => new Types.ObjectId(i)) } }).select('user').lean();
    const users: any[] = await (await this.m(code, 'User')).find({ _id: { $in: rows.map(r => r.user).filter(Boolean) } }).select('email isActive lastLogin mustChangePassword').lean();
    const byId = new Map(users.map(u => [String(u._id), u]));
    return Object.fromEntries(rows.map(r => [String(r._id), this.view(r.user && byId.get(String(r.user)))]));
  }

  /**
   * Give access (needs email + password the first time), reset the password, or pause / resume.
   * A new or reset password must be changed by them at their next sign-in.
   */
  async set(code: string, kind: FamilyKind, id: string, b: { email?: string; password?: string; isActive?: boolean }) {
    if (b.password !== undefined && !PASSWORD_RULE.test(b.password)) throw new BadRequestException(PASSWORD_HINT);
    const p = await this.person(code, kind, id);
    const User = await this.m(code, 'User');
    const u: any = p.user ? await User.findById(p.user) : null;

    if (!u) {
      if (b.isActive === false) throw new BadRequestException('They don’t have app access yet.');
      const email = String(b.email || this.personEmail(kind, p)).trim().toLowerCase();
      if (!email) throw new BadRequestException('Add an email to sign in with.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('That email doesn’t look right.');
      if (!b.password) throw new BadRequestException('Add a starting password, or press Make one.');
      if (await User.exists({ email })) throw new ConflictException('Someone already uses this email to sign in. Use a different email.');
      const nu: any = await User.create({
        firstName: p.firstName, lastName: p.lastName || '-', email, phone: kind === 'parent' ? p.phone : p.contact?.phone || p.phone,
        password: await bcrypt.hash(b.password, 10), role: kind, permissions: [], isActive: true,
        school: p.school, profile: p._id, profileModel: this.model(kind), mustChangePassword: true,
      });
      const set: any = { user: nu._id };
      if (kind === 'parent' && !p.email) set.email = email;
      if (kind === 'student' && !this.personEmail(kind, p)) set['contact.email'] = email;
      await (await this.m(code, this.model(kind))).updateOne({ _id: p._id }, { $set: set });
      return { created: true, login: this.view(nu) };
    }

    if (b.email !== undefined) {
      const email = String(b.email).trim().toLowerCase();
      if (email && email !== u.email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('That email doesn’t look right.');
        if (await User.exists({ email, _id: { $ne: u._id } })) throw new ConflictException('Someone already uses this email to sign in. Use a different email.');
        u.email = email;
      }
    }
    if (b.password) { u.password = await bcrypt.hash(b.password, 10); u.mustChangePassword = true; }
    if (b.isActive !== undefined) u.isActive = !!b.isActive;
    // older accounts made before this screen may miss the link back to the person
    if (!u.profile) { u.profile = p._id; u.profileModel = this.model(kind); }
    await u.save();
    return { created: false, login: this.view(u) };
  }
}
