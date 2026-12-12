import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { FeesService } from './fees.service';
import { applyRulesToFee, billMonth, rulesForBill, AdjustmentRule } from './fee-adjustments.util';
import { CreateFeeAdjustmentDto, QueryFeeAdjustmentDto, UpdateFeeAdjustmentDto } from './dto/fee-adjustment.dto';

const UNSETTLED = [FeeStatus.PENDING, FeeStatus.OVERDUE, FeeStatus.PARTIAL];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Standing discounts, waivers and extra charges per student.
 * New bills pick them up automatically (see FeesService.generateFeesFromStructure);
 * this service also updates the student's unpaid bills whenever a rule changes.
 */
@Injectable()
export class FeeAdjustmentsService {
  constructor(private readonly tenantDb: TenantDatabaseService) {}

  private async models(schoolCode: string) {
    const [Adj, Fee, Student] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'FeeAdjustment'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Student'),
    ]);
    return { Adj, Fee, Student };
  }

  private static validate(dto: Partial<CreateFeeAdjustmentDto>) {
    if (dto.kind && dto.kind !== 'waiver') {
      const v = Number(dto.value);
      if (!(v > 0)) throw new BadRequestException('Enter an amount or percentage greater than 0');
      if (dto.valueType === 'percent' && v > 100 && dto.kind === 'discount') throw new BadRequestException('A discount cannot be more than 100%');
    }
    if (dto.startDate && dto.endDate && new Date(dto.endDate) < new Date(dto.startDate)) {
      throw new BadRequestException('"Until" must be after "From"');
    }
  }

  async list(schoolCode: string, q: QueryFeeAdjustmentDto) {
    const { Adj, Student } = await this.models(schoolCode);
    const filter: any = {};
    if (q.academicYear) filter.academicYear = new Types.ObjectId(q.academicYear);
    if (q.student) filter.student = new Types.ObjectId(q.student);
    if (q.kind) filter.kind = q.kind;
    if (q.status !== 'all') filter.isActive = q.status === 'stopped' ? false : true;
    const and: any[] = [];
    if (q.classId) {
      const ids = await Student.find({ currentClass: new Types.ObjectId(q.classId) }).select('_id').limit(10000).lean();
      and.push({ student: { $in: ids.map((x: any) => x._id) } });
    }
    if (q.search?.trim()) {
      const rx = new RegExp(esc(q.search.trim()), 'i');
      const ids = await Student.find({ $or: [{ firstName: rx }, { lastName: rx }, { admissionNumber: rx }] }).select('_id').limit(5000).lean();
      and.push({ $or: [{ student: { $in: ids.map((x: any) => x._id) } }, { label: rx }] });
    }
    if (and.length) filter.$and = and;
    const page = Math.max(1, Number(q.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit) || 50));
    const [data, total] = await Promise.all([
      Adj.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
        .populate({ path: 'student', select: 'firstName lastName admissionNumber currentClass currentSection', populate: { path: 'currentClass', select: 'name' } })
        .lean(),
      Adj.countDocuments(filter),
    ]);
    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async create(schoolCode: string, dto: CreateFeeAdjustmentDto, userId?: string) {
    FeeAdjustmentsService.validate(dto);
    const { Adj, Student } = await this.models(schoolCode);
    let studentIds = (dto.studentIds || []).filter(id => Types.ObjectId.isValid(id));
    if (dto.classId && dto.allStudentsInClass) {
      const rows = await Student.find(FeesService.billableStudentFilter(new Types.ObjectId(dto.classId), dto.section || null)).select('_id').lean();
      studentIds = rows.map((r: any) => String(r._id));
    }
    studentIds = [...new Set(studentIds)];
    if (!studentIds.length) throw new BadRequestException('Choose at least one student');
    if (studentIds.length > 5000) throw new BadRequestException('Too many students at once (max 5000)');

    const groupId = studentIds.length > 1 ? randomUUID() : undefined;
    const base = {
      academicYear: new Types.ObjectId(dto.academicYear),
      kind: dto.kind,
      valueType: dto.kind === 'waiver' ? 'percent' : dto.valueType || 'percent',
      value: dto.kind === 'waiver' ? 100 : Number(dto.value) || 0,
      feeHeads: (dto.feeHeads || []).map(h => h.trim()).filter(Boolean),
      label: dto.label.trim(),
      repeat: dto.repeat || 'every',
      startDate: dto.startDate ? new Date(dto.startDate) : new Date(),
      endDate: dto.endDate ? new Date(dto.endDate) : undefined,
      note: dto.note,
      groupId,
      isActive: true,
      ...(userId && Types.ObjectId.isValid(userId) ? { createdBy: new Types.ObjectId(userId) } : {}),
    };
    const docs = await Adj.insertMany(studentIds.map(id => ({ ...base, student: new Types.ObjectId(id) })));

    let billsUpdated = 0;
    if (dto.applyToUnpaid !== false) {
      for (const id of studentIds) billsUpdated += await this.refreshStudent(schoolCode, id, dto.academicYear);
    }
    return { created: docs.length, billsUpdated, groupId, ids: docs.map((d: any) => String(d._id)), studentIds };
  }

  async get(schoolCode: string, id: string) {
    const { Adj } = await this.models(schoolCode);
    return Adj.findById(id).lean();
  }

  async update(schoolCode: string, id: string, dto: UpdateFeeAdjustmentDto) {
    const { Adj } = await this.models(schoolCode);
    const adj = await Adj.findById(id);
    if (!adj) throw new NotFoundException('Not found');
    FeeAdjustmentsService.validate({ kind: dto.kind ?? adj.kind, value: dto.value ?? adj.value, valueType: dto.valueType ?? adj.valueType, startDate: dto.startDate ?? adj.startDate, endDate: dto.endDate ?? adj.endDate } as any);
    for (const k of ['kind', 'valueType', 'value', 'feeHeads', 'label', 'repeat', 'note', 'isActive'] as const) {
      if ((dto as any)[k] !== undefined) (adj as any)[k] = (dto as any)[k];
    }
    if (dto.startDate !== undefined) adj.startDate = new Date(dto.startDate);
    if (dto.endDate !== undefined) adj.endDate = dto.endDate ? new Date(dto.endDate) : undefined;
    if (adj.kind === 'waiver') { adj.value = 100; adj.valueType = 'percent'; }
    await adj.save();
    const billsUpdated = await this.refreshStudent(schoolCode, String(adj.student), String(adj.academicYear));
    return { adjustment: adj, billsUpdated };
  }

  /** Stop a rule. Bills already paid are not touched; unpaid bills are recalculated. */
  async stop(schoolCode: string, id: string) {
    return this.update(schoolCode, id, { isActive: false } as any);
  }

  /**
   * Recalculate a student's unsettled bills of one academic year from their rules.
   * Returns how many bills changed.
   */
  async refreshStudent(schoolCode: string, studentId: string, academicYearId: string): Promise<number> {
    const { Adj, Fee } = await this.models(schoolCode);
    const student = new Types.ObjectId(studentId);
    const year = new Types.ObjectId(academicYearId);
    const rules = (await Adj.find({ student, academicYear: year }).lean()) as unknown as AdjustmentRule[];
    const fees = await Fee.find({
      student, academicYear: year,
      $or: [{ status: { $in: UNSETTLED } }, { status: FeeStatus.WAIVED, adjustmentDiscount: { $gt: 0 } }],
    }).sort({ dueDate: 1 });

    // "once" rules not used yet go to the earliest unpaid bill on/after their start month
    const firstFor = new Map<string, string>();
    for (const r of rules) {
      if (r.repeat !== 'once' || r.usedOnFee || r.isActive === false) continue;
      const first = fees.find((f: any) => billMonth(f) >= new Date(new Date(r.startDate).getFullYear(), new Date(r.startDate).getMonth(), 1)
        && (!r.endDate || billMonth(f) <= new Date(r.endDate)));
      if (first) firstFor.set(String(r._id), String(first._id));
    }

    let changed = 0;
    for (const fee of fees) {
      const money = () => JSON.stringify([fee.totalAmount, fee.discount, fee.netAmount, fee.balanceAmount, fee.adjustments || []]);
      const before = money();
      const statusBefore = fee.status;
      const applicable = rulesForBill(rules, fee, r => firstFor.get(String(r._id)) === String(fee._id));
      applyRulesToFee(fee, applicable);
      const amountsChanged = before !== money();
      if (amountsChanged || statusBefore !== fee.status) await fee.save();
      if (amountsChanged) changed++;
      for (const r of applicable) {
        if (r.repeat === 'once' && !r.usedOnFee) await Adj.updateOne({ _id: r._id }, { usedOnFee: fee._id });
      }
    }
    return changed;
  }
}
