import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { School, SchoolDocument } from '../../database/schemas/school.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { StudentStatus } from '../../common/enums/student-status.enum';
import { CancelTransferDto, CompleteTransferDto, CreateTransferDto, QueryTransfersDto } from './dto/transfer.dto';

/** Who is asking: the school's database code, the main-database school id and the user id. */
export interface TransferActor { code: string; schoolId?: string; userId: string }

/** Students in these states can be transferred out. */
const CAN_LEAVE = [StudentStatus.ACTIVE, StudentStatus.SUSPENDED, StudentStatus.TRANSFERRED_IN] as string[];
const STATUS_WORDS: Record<string, string> = {
  transferred_out: 'has already left (transferred out)',
  graduated: 'has already graduated',
  dropped: 'has dropped out',
  inactive: 'is marked inactive',
  pending_approval: 'is still waiting for admission approval',
  rejected: 'had their admission rejected',
};
const DAY = 864e5;

/** A YYYY-MM-DD (or ISO) string as local midnight, so dates compare by calendar day. */
function day(v: string | Date): Date {
  if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : day(new Date(v));
}
const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class TransfersService {
  constructor(
    @InjectModel(School.name) private readonly schoolModel: Model<SchoolDocument>,
    private readonly tenants: TenantDatabaseService,
  ) {}

  private m(code: string, name: string): Promise<Model<any>> {
    if (!code) throw new BadRequestException('This action needs a school account');
    return this.tenants.getTenantModel<any>(code, name);
  }

  private oid(id: string, what = 'Transfer') {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException(`${what} not found`);
    return new Types.ObjectId(id);
  }

  /** Date rules shared by start and edit. */
  private checkDates(student: any, transferDate: string | Date, lastAttendanceDate?: string | Date) {
    const today = day(new Date());
    const leave = day(transferDate);
    if (leave.getTime() > today.getTime() + 180 * DAY) throw new BadRequestException('Leaving date can be at most 6 months from today');
    if (leave.getTime() < today.getTime() - 365 * DAY) throw new BadRequestException('Leaving date cannot be more than a year ago');
    if (student.admissionDate && leave < day(student.admissionDate)) {
      throw new BadRequestException(`Leaving date cannot be before the admission date (${fmt(day(student.admissionDate))})`);
    }
    if (lastAttendanceDate) {
      const last = day(lastAttendanceDate);
      // a planned transfer can have its last day ahead; it only has to come on or before the leaving date
      if (last > leave) throw new BadRequestException('The last day in class must be on or before the leaving date');
      if (student.admissionDate && last < day(student.admissionDate)) throw new BadRequestException('Last attendance date cannot be before the admission date');
    }
  }

  private async classLabel(code: string, classId: any, section?: string) {
    if (!classId) return '';
    const C = await this.m(code, 'Class');
    const c = await C.findById(classId).select('name').lean<any>();
    return c ? `${c.name}${section ? ' ' + section : ''}` : '';
  }

  /** Start: the student is leaving. They stay in class until the transfer is completed. */
  async create(dto: CreateTransferDto, a: TransferActor) {
    const [S, T] = await Promise.all([this.m(a.code, 'Student'), this.m(a.code, 'Transfer')]);
    const student = await S.findById(this.oid(dto.studentId, 'Student')).lean<any>();
    if (!student) throw new NotFoundException('Student not found');
    const name = `${student.firstName} ${student.lastName}`;
    if (!CAN_LEAVE.includes(student.status)) {
      throw new BadRequestException(`${name} ${STATUS_WORDS[student.status] || `is ${student.status}`}, so a transfer cannot be started`);
    }
    if (await T.exists({ student: student._id, status: 'pending' })) {
      throw new ConflictException(`${name} already has a transfer waiting to be completed`);
    }
    this.checkDates(student, dto.transferDate, dto.lastAttendanceDate);
    const lastClass = await this.classLabel(a.code, student.currentClass, student.currentSection);
    const t = await T.create({
      student: student._id,
      transferType: 'out',
      fromSchool: a.schoolId && Types.ObjectId.isValid(a.schoolId) ? new Types.ObjectId(a.schoolId) : undefined,
      externalSchoolName: dto.toSchool,
      externalSchoolAddress: dto.toSchoolAddress,
      transferDate: day(dto.transferDate),
      lastAttendanceDate: dto.lastAttendanceDate ? day(dto.lastAttendanceDate) : undefined,
      reason: dto.reason,
      conductCertificate: dto.conduct,
      remarks: dto.remarks,
      lastClassAttended: lastClass,
      academicYear: student.currentAcademicYear,
      class: student.currentClass,
      section: student.currentSection,
      processedBy: new Types.ObjectId(a.userId),
      status: 'pending',
    });
    return this.findOne(String(t._id), a);
  }

  /** Fix details of a transfer that is still waiting. */
  async update(id: string, dto: Partial<CreateTransferDto>, a: TransferActor) {
    const [S, T] = await Promise.all([this.m(a.code, 'Student'), this.m(a.code, 'Transfer')]);
    const t = await T.findById(this.oid(id));
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status !== 'pending') throw new BadRequestException(`Only a waiting transfer can be changed; this one is ${t.status}`);
    if (dto.studentId && String(dto.studentId) !== String(t.student)) throw new BadRequestException('The student of a transfer cannot be changed. Cancel it and start a new one.');
    const student = await S.findById(t.student).lean<any>();
    if (!student) throw new NotFoundException('Student not found');
    const last = dto.lastAttendanceDate !== undefined ? dto.lastAttendanceDate : t.lastAttendanceDate;
    this.checkDates(student, dto.transferDate ?? t.transferDate, last || undefined);
    if (dto.toSchool !== undefined) t.externalSchoolName = dto.toSchool;
    if (dto.toSchoolAddress !== undefined) t.externalSchoolAddress = dto.toSchoolAddress;
    if (dto.reason !== undefined) t.reason = dto.reason;
    if (dto.transferDate) t.transferDate = day(dto.transferDate);
    if (dto.lastAttendanceDate !== undefined) t.lastAttendanceDate = dto.lastAttendanceDate ? day(dto.lastAttendanceDate) : undefined;
    if (dto.conduct !== undefined) t.conductCertificate = dto.conduct;
    if (dto.remarks !== undefined) t.remarks = dto.remarks;
    await t.save();
    return this.findOne(id, a);
  }

  /** Complete: the student leaves the class today and the certificate number is issued. */
  async complete(id: string, dto: CompleteTransferDto, a: TransferActor) {
    const [S, T, F, U] = await Promise.all(['Student', 'Transfer', 'Fee', 'User'].map((n) => this.m(a.code, n)));
    const t = await T.findById(this.oid(id));
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status === 'completed') throw new ConflictException('This transfer is already completed');
    if (t.status === 'cancelled') throw new BadRequestException('A cancelled transfer cannot be completed. Start a new one.');
    const student = await S.findById(t.student);
    if (!student) throw new NotFoundException('Student not found');
    const name = `${student.firstName} ${student.lastName}`;
    if (!CAN_LEAVE.includes(student.status)) throw new BadRequestException(`${name} ${STATUS_WORDS[student.status] || `is ${student.status}`}`);

    const today = day(new Date());
    const leave = day(t.transferDate);
    if (leave > today) {
      throw new BadRequestException(`The leaving date is ${fmt(leave)}. The transfer can be completed on or after that day, or change the leaving date.`);
    }
    const last = dto.lastAttendanceDate ? day(dto.lastAttendanceDate) : t.lastAttendanceDate ? day(t.lastAttendanceDate) : undefined;
    if (last && last > leave) throw new BadRequestException('Last attendance date cannot be after the leaving date');
    if (last && last > today) throw new BadRequestException('Last attendance date cannot be in the future');
    const conduct = dto.conduct || t.conductCertificate;
    if (!conduct) throw new BadRequestException("Choose the student's conduct for the transfer certificate");

    // Certificate number: TC/<year>/<4-digit sequence>, unique within the school
    const year = today.getFullYear();
    const prefix = `TC/${year}/`;
    const lastTc = await T.findOne({ transferCertificateNumber: new RegExp('^' + esc(prefix)) }).sort({ transferCertificateNumber: -1 }).select('transferCertificateNumber').lean<any>();
    let seq = lastTc ? parseInt(lastTc.transferCertificateNumber.slice(prefix.length), 10) + 1 : 1;

    t.status = 'completed';
    t.lastAttendanceDate = last;
    t.conductCertificate = conduct;
    if (dto.remarks !== undefined) t.remarks = dto.remarks;
    t.transferCertificateDate = new Date();
    t.completedAt = new Date();
    t.completedBy = new Types.ObjectId(a.userId);
    for (let tries = 0; ; tries++) {
      t.transferCertificateNumber = prefix + String(seq).padStart(4, '0');
      try { await t.save(); break; } catch (e: any) {
        if (e?.code === 11000 && tries < 5) { seq++; continue; }
        throw e;
      }
    }

    // The student leaves: their year record is closed as "transferred" by the student hooks
    const school = await this.schoolName(a);
    student.status = StudentStatus.TRANSFERRED_OUT;
    student.transferHistory = [...(student.transferHistory || []), {
      type: 'out', date: t.transferDate, fromSchool: school.name, toSchool: t.externalSchoolName,
      reason: t.reason, transferCertificateNumber: t.transferCertificateNumber, remarks: t.remarks || '',
    }];
    await student.save();

    // Their app login stops working
    if (student.user) await U.updateOne({ _id: student.user }, { $set: { isActive: false } });

    // Unpaid bills that fall due after the leaving date are not owed
    if (dto.removeLaterBills !== false) {
      const res = await F.deleteMany({
        student: student._id,
        dueDate: { $gt: new Date(leave.getTime() + DAY - 1) },
        paidAmount: { $in: [0, null] },
        'payments.0': { $exists: false },
      });
      t.removedBills = res.deletedCount || 0;
      await t.save();
    }
    return this.findOne(id, a);
  }

  async cancel(id: string, dto: CancelTransferDto, a: TransferActor) {
    const T = await this.m(a.code, 'Transfer');
    const t = await T.findById(this.oid(id));
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status === 'completed') throw new BadRequestException('A completed transfer cannot be cancelled. The student has already left.');
    if (t.status === 'cancelled') throw new ConflictException('This transfer is already cancelled');
    t.status = 'cancelled';
    t.cancelReason = dto.reason;
    t.cancelledAt = new Date();
    t.cancelledBy = new Types.ObjectId(a.userId);
    await t.save();
    return this.findOne(id, a);
  }

  /** Unpaid bills due on or before the leaving date, so staff can settle them first. */
  private async dues(code: string, studentIds: any[], until: Map<string, Date>) {
    if (!studentIds.length) return new Map<string, { count: number; amount: number }>();
    const F = await this.m(code, 'Fee');
    const bills = await F.find({ student: { $in: studentIds }, status: { $in: ['pending', 'partial', 'overdue'] }, balanceAmount: { $gt: 0 } })
      .select('student dueDate balanceAmount').lean<any[]>();
    const out = new Map<string, { count: number; amount: number }>();
    for (const b of bills) {
      const k = String(b.student);
      const lim = until.get(k);
      if (lim && b.dueDate && day(b.dueDate) > lim) continue;
      const cur = out.get(k) || { count: 0, amount: 0 };
      cur.count++; cur.amount += b.balanceAmount || 0;
      out.set(k, cur);
    }
    return out;
  }

  private shape(t: any, dues?: { count: number; amount: number }) {
    const s = t.student || {};
    return {
      _id: t._id,
      status: t.status,
      student: s._id ? {
        _id: s._id, name: `${s.firstName} ${s.lastName}`, admissionNumber: s.admissionNumber,
        status: s.status, photo: s.photo,
      } : null,
      fromClass: t.lastClassAttended || '',
      toSchool: t.externalSchoolName || '',
      toSchoolAddress: t.externalSchoolAddress || '',
      reason: t.reason || '',
      transferDate: t.transferDate,
      lastAttendanceDate: t.lastAttendanceDate,
      conduct: t.conductCertificate || '',
      remarks: t.remarks || '',
      tcNumber: t.transferCertificateNumber || '',
      tcDate: t.transferCertificateDate,
      removedBills: t.removedBills || 0,
      cancelReason: t.cancelReason || '',
      createdAt: t.createdAt,
      completedAt: t.completedAt,
      cancelledAt: t.cancelledAt,
      dues: dues || { count: 0, amount: 0 },
    };
  }

  async findAll(q: QueryTransfersDto, a: TransferActor) {
    const [T, S] = await Promise.all([this.m(a.code, 'Transfer'), this.m(a.code, 'Student')]);
    const base: any = { transferType: { $ne: 'in' } };
    if (q.studentId) base.student = this.oid(q.studentId, 'Student');
    if (q.search) {
      const rx = new RegExp(esc(q.search), 'i');
      const parts = q.search.trim().split(/\s+/).map((p) => new RegExp(esc(p), 'i'));
      const sIds = await S.find({ $or: [{ admissionNumber: rx }, { $and: parts.map((p) => ({ $or: [{ firstName: p }, { lastName: p }] })) }] }).distinct('_id');
      base.$or = [{ student: { $in: sIds } }, { externalSchoolName: rx }, { transferCertificateNumber: rx }];
    }
    const filter = q.status ? { ...base, status: q.status } : base;
    const page = q.page || 1, limit = q.limit || 20;
    const [rows, total, counts] = await Promise.all([
      T.find(filter).sort({ status: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        .populate('student', 'firstName lastName admissionNumber status photo').lean<any[]>(),
      T.countDocuments(filter),
      T.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    const pending = rows.filter((r) => r.status === 'pending' && r.student?._id);
    const dues = await this.dues(a.code, pending.map((r) => r.student._id), new Map(pending.map((r) => [String(r.student._id), day(r.transferDate)])));
    const c: Record<string, number> = { pending: 0, completed: 0, cancelled: 0 };
    counts.forEach((x: any) => { if (x._id in c) c[x._id] = x.n; });
    return {
      data: rows.map((r) => this.shape(r, r.student?._id ? dues.get(String(r.student._id)) : undefined)),
      total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), counts: c,
    };
  }

  async findOne(id: string, a: TransferActor) {
    const T = await this.m(a.code, 'Transfer');
    const t = await T.findById(this.oid(id)).populate('student', 'firstName lastName admissionNumber status photo').lean<any>();
    if (!t) throw new NotFoundException('Transfer not found');
    let d: any;
    if (t.status === 'pending' && t.student?._id) d = (await this.dues(a.code, [t.student._id], new Map([[String(t.student._id), day(t.transferDate)]]))).get(String(t.student._id));
    return this.shape(t, d);
  }

  private async schoolName(a: TransferActor) {
    let s: any = a.schoolId && Types.ObjectId.isValid(a.schoolId) ? await this.schoolModel.findById(a.schoolId).lean() : null;
    if (!s) s = await this.schoolModel.findOne({ code: new RegExp('^' + esc(a.code) + '$', 'i') }).lean();
    if (!s) s = await (await this.m(a.code, 'School')).findOne().lean();
    const addr = s ? [s.address, s.city, s.state, s.country].filter(Boolean).join(', ') : '';
    return { name: s?.name || '', address: addr, phone: s?.phone || '', email: s?.email || '', logo: s?.logo || s?.branding?.logo || '' };
  }

  /** Everything printed on the transfer certificate. Only for completed transfers. */
  async certificate(id: string, a: TransferActor) {
    const [T, S, Y] = await Promise.all([this.m(a.code, 'Transfer'), this.m(a.code, 'Student'), this.m(a.code, 'AcademicYear')]);
    const t = await T.findById(this.oid(id)).lean<any>();
    if (!t) throw new NotFoundException('Transfer not found');
    if (t.status !== 'completed') throw new BadRequestException('The certificate is issued when the transfer is completed');
    const [s, y, school] = await Promise.all([
      S.findById(t.student).populate('parents', 'firstName lastName relationship').lean<any>(),
      t.academicYear ? Y.findById(t.academicYear).select('name').lean<any>() : null,
      this.schoolName(a),
    ]);
    const parents = (s?.parents || []).map((p: any) => ({ name: `${p.firstName} ${p.lastName || ''}`.trim(), relationship: p.relationship }));
    if (!parents.length && s?.guardianName) parents.push({ name: s.guardianName, relationship: s.guardianRelation || 'guardian' });
    return {
      school,
      tcNumber: t.transferCertificateNumber,
      tcDate: t.transferCertificateDate,
      student: s ? {
        name: [s.firstName, s.middleName, s.lastName].filter(Boolean).join(' '),
        admissionNumber: s.admissionNumber, admissionDate: s.admissionDate, dateOfBirth: s.dateOfBirth,
        gender: s.gender, nationality: s.nationality || '', parents,
      } : null,
      academicYear: y?.name || '',
      lastClass: t.lastClassAttended || '',
      transferDate: t.transferDate,
      lastAttendanceDate: t.lastAttendanceDate,
      toSchool: t.externalSchoolName || '',
      toSchoolAddress: t.externalSchoolAddress || '',
      reason: t.reason || '',
      conduct: t.conductCertificate || '',
      remarks: t.remarks || '',
    };
  }
}
