import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Parent, ParentDocument } from '../../database/schemas/parent.schema';
import { Student, StudentDocument } from '../../database/schemas/student.schema';
import { CreateParentDto } from './dto/create-parent.dto';
import { UpdateParentDto } from './dto/update-parent.dto';
import { QueryParentDto } from './dto/query-parent.dto';
import { LinkChildDto } from './dto/link-child.dto';
import { AppAccessService } from '../app-access/app-access.service';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { guardianToParent, phoneKey } from './guardian-link';

const CHILD_FIELDS = 'firstName lastName admissionNumber rollNumber currentClass currentSection status photo user';
const rx = (t: string) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/**
 * Parents and the students they belong to.
 * Every call works inside the school's own database (schoolCode); the shared models are only a
 * fallback for single-school installs without a code.
 */
@Injectable()
export class ParentsService {
  constructor(
    @InjectModel(Parent.name) private parentModel: Model<ParentDocument>,
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
    private tenantDatabaseService: TenantDatabaseService,
    private appAccess: AppAccessService,
  ) {}

  private async models(code?: string) {
    if (!code) return { P: this.parentModel as Model<any>, S: this.studentModel as Model<any>, C: null as Model<any> | null };
    const [P, S, C] = await Promise.all([
      this.tenantDatabaseService.getTenantModel<any>(code, 'Parent'),
      this.tenantDatabaseService.getTenantModel<any>(code, 'Student'),
      this.tenantDatabaseService.getTenantModel<any>(code, 'Class'),
    ]);
    return { P, S, C };
  }
  private oid(id: string, what = 'ID'): Types.ObjectId {
    if (!id || !Types.ObjectId.isValid(id)) throw new BadRequestException(`Invalid ${what}`);
    return new Types.ObjectId(id);
  }
  /** children with their class name, so screens can say "Aisha · Class 5 B" */
  private async withChildren(parents: any[], S: Model<any>, C: Model<any> | null) {
    const ids = [...new Set(parents.flatMap(p => (p.children || []).map(String)))];
    if (!ids.length) return parents.map(p => ({ ...p, hasLogin: !!p.user, children: [] }));
    const kids: any[] = await S.find({ _id: { $in: ids.map(i => new Types.ObjectId(i)) } }).select(CHILD_FIELDS).lean();
    const classIds = [...new Set(kids.map(k => String(k.currentClass || '')).filter(Boolean))];
    const classes: any[] = C && classIds.length ? await C.find({ _id: { $in: classIds.map(i => new Types.ObjectId(i)) } }).select('name').lean() : [];
    const cName = new Map(classes.map(c => [String(c._id), c.name]));
    const byId = new Map(kids.map(k => [String(k._id), {
      _id: k._id, firstName: k.firstName, lastName: k.lastName, admissionNumber: k.admissionNumber, rollNumber: k.rollNumber, photo: k.photo,
      status: k.status, classId: k.currentClass || null, className: cName.get(String(k.currentClass || '')) || '', section: k.currentSection || '', hasLogin: !!k.user,
    }]));
    return parents.map(p => ({ ...p, hasLogin: !!p.user, children: (p.children || []).map((c: any) => byId.get(String(c))).filter(Boolean) }));
  }

  private async assertEmailFree(P: Model<any>, email?: string, exceptId?: string) {
    if (!email) return;
    const q: any = { email: email.trim().toLowerCase() };
    if (exceptId) q._id = { $ne: new Types.ObjectId(exceptId) };
    if (await P.exists(q)) throw new ConflictException('Another parent already uses this email.');
  }

  async create(dto: CreateParentDto, schoolId: string, schoolCode?: string) {
    const { P, S, C } = await this.models(schoolCode);
    await this.assertEmailFree(P, dto.email);
    const { studentIds = [], login, ...rest } = dto as any;
    if (login) await this.appAccess.precheck(schoolCode as string, login, rest.email);
    const kids = studentIds.length ? await S.find({ _id: { $in: studentIds.map((i: string) => this.oid(i, 'student ID')) } }).select('_id').lean() : [];
    if (kids.length !== new Set(studentIds).size) throw new NotFoundException('One of the students was not found.');
    const parent: any = await P.create({
      ...rest, lastName: rest.lastName || '', email: rest.email ? rest.email.trim().toLowerCase() : undefined,
      school: schoolId ? new Types.ObjectId(schoolId) : undefined, children: kids.map((k: any) => k._id),
    });
    if (kids.length) await S.updateMany({ _id: { $in: kids.map((k: any) => k._id) } }, { $addToSet: { parents: parent._id } });
    if (dto.isPrimary && kids.length) await this.makePrimary(P, parent._id, kids.map((k: any) => k._id));
    if (login && schoolCode) {
      const r = await this.appAccess.set(schoolCode, 'parent', String(parent._id), { email: login.email || rest.email, password: login.password });
      parent.user = (r.login as any)?.userId;
    }
    return (await this.withChildren([parent.toObject()], S, C))[0];
  }

  async findAll(schoolId: string, f: QueryParentDto, schoolCode?: string) {
    const { P, S, C } = await this.models(schoolCode);
    const and: any[] = [];
    if (f.relationship) and.push({ relationship: f.relationship });
    if (f.isActive !== undefined) and.push({ isActive: f.isActive });
    if (f.isPrimary !== undefined) and.push({ isPrimary: f.isPrimary });
    if (f.linked === 'yes') and.push({ 'children.0': { $exists: true } });
    if (f.linked === 'no') and.push({ $or: [{ children: { $exists: false } }, { children: { $size: 0 } }] });
    if (f.login === 'yes') and.push({ user: { $ne: null } });
    if (f.login === 'no') and.push({ $or: [{ user: null }, { user: { $exists: false } }] });
    if (f.classId) {
      const sq: any = { currentClass: this.oid(f.classId, 'class ID') };
      if (f.section) sq.currentSection = f.section;
      const ids = (await S.find(sq).select('_id').lean()).map((s: any) => s._id);
      and.push({ children: { $in: ids } });
    }
    const terms = (f.search || '').trim().split(/\s+/).filter(Boolean).slice(0, 5);
    if (terms.length) {
      // a parent matches by their own name / phone / email, or by a child's name or admission number
      const kidQ = { $and: terms.map(t => ({ $or: [{ firstName: rx(t) }, { lastName: rx(t) }, { admissionNumber: rx(t) }] })) };
      const kidIds = (await S.find(kidQ).select('_id').limit(500).lean()).map((s: any) => s._id);
      const own = { $and: terms.map(t => ({ $or: [{ firstName: rx(t) }, { lastName: rx(t) }, { email: rx(t) }, { phone: rx(t) }, { alternatePhone: rx(t) }] })) };
      and.push({ $or: [own, ...(kidIds.length ? [{ children: { $in: kidIds } }] : [])] });
    }
    const query = and.length ? { $and: and } : {};
    const page = f.page || 1; const limit = Math.min(f.limit || 20, 200);
    const [rows, total, linkedCount, allCount, loginCount] = await Promise.all([
      P.find(query).sort({ firstName: 1, lastName: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      P.countDocuments(query),
      P.countDocuments({ 'children.0': { $exists: true } }),
      P.countDocuments({}),
      P.countDocuments({ user: { $ne: null } }),
    ]);
    return {
      data: await this.withChildren(rows, S, C),
      pagination: { total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) },
      facets: { all: allCount, linked: linkedCount, notLinked: allCount - linkedCount, withLogin: loginCount },
    };
  }

  async findOne(id: string, _schoolId: string, schoolCode?: string) {
    const { P, S, C } = await this.models(schoolCode);
    const p = await P.findById(this.oid(id, 'parent ID')).lean();
    if (!p) throw new NotFoundException('Parent not found');
    return (await this.withChildren([p], S, C))[0];
  }

  async update(id: string, dto: UpdateParentDto, schoolId: string, schoolCode?: string) {
    const { P } = await this.models(schoolCode);
    const _id = this.oid(id, 'parent ID');
    if (dto.email) await this.assertEmailFree(P, dto.email, id);
    const { studentIds: _ignored, ...set } = dto as any;
    if (set.email) set.email = set.email.trim().toLowerCase();
    const p = await P.findOneAndUpdate({ _id }, { $set: set }, { new: true });
    if (!p) throw new NotFoundException('Parent not found');
    return this.findOne(id, schoolId, schoolCode);
  }

  async remove(id: string, _schoolId: string, schoolCode?: string): Promise<void> {
    const { P, S } = await this.models(schoolCode);
    const _id = this.oid(id, 'parent ID');
    const p: any = await P.findById(_id).lean();
    if (!p) throw new NotFoundException('Parent not found');
    if (p.children?.length) await S.updateMany({ _id: { $in: p.children } }, { $pull: { parents: _id } });
    // their app sign-in goes too, so nobody can still sign in as a parent who no longer exists
    const User: any = schoolCode ? await this.tenantDatabaseService.getTenantModel<any>(schoolCode, 'User').catch(() => null) : (P as any).db?.models?.['User'];
    if (User) await User.deleteMany({ role: 'parent', $or: [{ profile: _id }, ...(p.user ? [{ _id: p.user }] : [])] });
    await P.deleteOne({ _id });
  }

  async linkChild(parentId: string, dto: LinkChildDto, schoolId: string, schoolCode?: string) {
    const { P, S } = await this.models(schoolCode);
    const pid = this.oid(parentId, 'parent ID'); const sid = this.oid(dto.studentId, 'student ID');
    const [p, s]: any[] = await Promise.all([P.findById(pid).select('children').lean(), S.findById(sid).select('_id').lean()]);
    if (!p) throw new NotFoundException('Parent not found');
    if (!s) throw new NotFoundException('Student not found');
    if ((p.children || []).some((c: any) => String(c) === String(sid))) throw new ConflictException('This student is already linked to this parent.');
    await Promise.all([P.updateOne({ _id: pid }, { $addToSet: { children: sid } }), S.updateOne({ _id: sid }, { $addToSet: { parents: pid } })]);
    if (dto.setAsPrimary) await this.makePrimary(P, pid, [sid]);
    return this.findOne(parentId, schoolId, schoolCode);
  }

  async unlinkChild(parentId: string, childId: string, schoolId: string, schoolCode?: string) {
    const { P, S } = await this.models(schoolCode);
    const pid = this.oid(parentId, 'parent ID'); const sid = this.oid(childId, 'student ID');
    const p: any = await P.findById(pid).select('children').lean();
    if (!p) throw new NotFoundException('Parent not found');
    if (!(p.children || []).some((c: any) => String(c) === String(sid))) throw new BadRequestException('This student is not linked to this parent.');
    await Promise.all([P.updateOne({ _id: pid }, { $pull: { children: sid } }), S.updateOne({ _id: sid }, { $pull: { parents: pid } })]);
    return this.findOne(parentId, schoolId, schoolCode);
  }

  /** The first person the school calls for these children. Other parents of the same children stop being primary. */
  private async makePrimary(P: Model<any>, pid: Types.ObjectId, children: Types.ObjectId[]) {
    if (children.length) await P.updateMany({ children: { $in: children }, _id: { $ne: pid } }, { $set: { isPrimary: false } });
    await P.updateOne({ _id: pid }, { $set: { isPrimary: true } });
  }

  async setAsPrimaryContact(parentId: string, schoolId: string, schoolCode?: string) {
    const { P } = await this.models(schoolCode);
    const pid = this.oid(parentId, 'parent ID');
    const p: any = await P.findById(pid).select('children').lean();
    if (!p) throw new NotFoundException('Parent not found');
    await this.makePrimary(P, pid, p.children || []);
    return this.findOne(parentId, schoolId, schoolCode);
  }

  async findByStudent(studentId: string, _schoolId: string, schoolCode?: string) {
    const { P, S, C } = await this.models(schoolCode);
    const sid = this.oid(studentId, 'student ID');
    const s: any = await S.findById(sid).select('parents guardianName guardianPhone guardianRelation').lean();
    if (!s) throw new NotFoundException('Student not found');
    const parents = await P.find({ $or: [{ children: sid }, { _id: { $in: s.parents || [] } }] }).sort({ isPrimary: -1, firstName: 1 }).lean();
    const rows = await this.withChildren(parents, S, C);
    // guardian details typed on the admission form that are not a parent record yet
    const known = new Set(parents.map((p: any) => phoneKey(p.phone)));
    const guardian = s.guardianPhone && !known.has(phoneKey(s.guardianPhone)) ? { name: s.guardianName || '', phone: s.guardianPhone, relationship: s.guardianRelation || 'guardian' } : null;
    return { data: rows, guardian };
  }

  /**
   * Turns the guardian name and phone typed on student forms into parent records linked to those students.
   * A phone already used by a parent links to that parent, so brothers and sisters share one family.
   */
  async fromGuardians(schoolId: string, schoolCode?: string, dryRun = false) {
    const { P, S } = await this.models(schoolCode);
    const studs: any[] = await S.find({ guardianPhone: { $nin: [null, ''] }, $or: [{ parents: { $exists: false } }, { parents: { $size: 0 } }] })
      .select('guardianName guardianPhone guardianRelation lastName').lean();
    if (dryRun) return { students: studs.length };
    let created = 0, linked = 0;
    for (const s of studs) {
      const r = await guardianToParent(P, S, s, schoolId);
      if (r === 'created') created++; else if (r === 'linked') linked++;
    }
    return { students: studs.length, created, linked };
  }
}
