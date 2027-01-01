import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { FeesService } from './fees.service';
import { FeeAdjustmentsService } from './fee-adjustments.service';
import { statusFor } from './fee-adjustments.util';

export interface ActivityUser { sub?: string; id?: string; email?: string; schoolCode?: string }

export interface ActivityEntry {
  type: string;
  title: string;
  detail?: string;
  studentId?: any;
  /** shown instead of a single student, e.g. "6 students" */
  studentLabel?: string;
  className?: string;
  feeIds?: any[];
  amount?: number;
  undo?: Record<string, any> | null;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const oid = (v: any) => (v instanceof Types.ObjectId ? v : Types.ObjectId.isValid(String(v)) ? new Types.ObjectId(String(v)) : undefined);

/**
 * "Recent activity" for fees: every money action is written here with what is
 * needed to undo it, so a mistake can be found (who / which student / when)
 * and reversed in one click.
 */
@Injectable()
export class FeeActivityService {
  private readonly logger = new Logger(FeeActivityService.name);
  private names = new Map<string, string>();

  constructor(
    private readonly tenantDb: TenantDatabaseService,
    private readonly fees: FeesService,
    private readonly adjustments: FeeAdjustmentsService,
  ) {}

  private model(schoolCode: string) { return this.tenantDb.getTenantModel<any>(schoolCode, 'FeeActivity'); }

  private async userName(schoolCode: string, user?: ActivityUser): Promise<string> {
    if (!user?.email) return 'System';
    const key = `${schoolCode}:${user.email}`;
    if (this.names.has(key)) return this.names.get(key)!;
    let name = user.email;
    try {
      const u = await this.tenantDb.findTenantUserByEmail(schoolCode, user.email);
      const full = `${u?.firstName || ''} ${u?.lastName || ''}`.trim();
      if (full) name = full;
    } catch { /* keep email */ }
    this.names.set(key, name);
    return name;
  }

  /** Never throws: the money action already happened, the log must not break it. */
  async record(schoolCode: string, user: ActivityUser | undefined, e: ActivityEntry): Promise<any> {
    try {
      const Activity = await this.model(schoolCode);
      let studentName = e.studentLabel, className = e.className, admissionNumber: string | undefined;
      const sid = oid(e.studentId);
      if (sid && !studentName) {
        const Student = await this.tenantDb.getTenantModel<any>(schoolCode, 'Student');
        const st: any = await Student.findById(sid).select('firstName lastName admissionNumber currentClass currentSection')
          .populate({ path: 'currentClass', select: 'name' }).lean();
        if (st) {
          studentName = `${st.firstName || ''} ${st.lastName || ''}`.trim();
          admissionNumber = st.admissionNumber;
          className = className || [st.currentClass?.name, st.currentSection].filter(Boolean).join(' · ');
        }
      }
      const by = oid(user?.sub || user?.id);
      return await Activity.create({
        type: e.type, title: e.title, detail: e.detail, student: sid, studentName, className, admissionNumber,
        feeIds: (e.feeIds || []).map(oid).filter(Boolean), amount: round2(e.amount || 0),
        ...(by ? { by } : {}), byName: await this.userName(schoolCode, user), undo: e.undo || null,
      });
    } catch (err: any) {
      this.logger.warn(`Could not record fee activity: ${err?.message}`);
      return null;
    }
  }

  private readonly tidied = new Set<string>();
  /**
   * Once per school after a restart: drop history lines about students that were removed
   * completely (that only happens to records added by mistake, with no payments).
   */
  private async tidyOrphans(schoolCode: string): Promise<void> {
    if (!schoolCode || this.tidied.has(schoolCode)) return;
    this.tidied.add(schoolCode);
    try {
      const [Activity, Student] = await Promise.all([this.model(schoolCode), this.tenantDb.getTenantModel<any>(schoolCode, 'Student')]);
      const ids: any[] = await Activity.distinct('student', { student: { $ne: null } });
      if (ids.length) {
        const alive = new Set((await Student.find({ _id: { $in: ids } }).select('_id').lean()).map((x: any) => String(x._id)));
        const gone = ids.filter((x) => !alive.has(String(x)));
        if (gone.length) await Activity.deleteMany({ student: { $in: gone } });
      }
    } catch { /* tidy-up never blocks the list */ }
  }

  async list(schoolCode: string, q: { studentId?: string; limit?: number; page?: number; type?: string }) {
    await this.tidyOrphans(schoolCode);
    const Activity = await this.model(schoolCode);
    const filter: any = {};
    if (q.studentId && oid(q.studentId)) filter.student = oid(q.studentId);
    if (q.type) {
      const types = String(q.type).split(',').map(t => t.trim()).filter(Boolean).slice(0, 12);
      filter.type = types.length > 1 ? { $in: types } : types[0];
    }
    const limit = Math.min(100, Math.max(1, Number(q.limit) || 20));
    const page = Math.max(1, Number(q.page) || 1);
    const [data, total] = await Promise.all([
      Activity.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Activity.countDocuments(filter),
    ]);
    return {
      data: data.map(({ undo, ...a }: any) => ({ ...a, canUndo: !!undo && !a.undoneAt })),
      total, page, limit, totalPages: Math.ceil(total / limit),
    };
  }

  /** Reasons used before (most used first), so they can be picked again in one click. */
  async reasons(schoolCode: string) {
    const [Adj, Fee] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'FeeAdjustment'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
    ]);
    const [rules, changes] = await Promise.all([
      Adj.aggregate([{ $group: { _id: { kind: '$kind', label: '$label' }, n: { $sum: 1 }, last: { $max: '$createdAt' } } }, { $sort: { n: -1, last: -1 } }, { $limit: 200 }]),
      Fee.aggregate([
        { $match: { 'changeLog.0': { $exists: true } } },
        { $unwind: '$changeLog' },
        { $group: { _id: { kind: '$changeLog.type', label: '$changeLog.reason' }, n: { $sum: 1 }, last: { $max: '$changeLog.at' } } },
        { $sort: { n: -1, last: -1 } }, { $limit: 200 },
      ]),
    ]);
    const out: Record<string, string[]> = { discount: [], waiver: [], extra: [], billDiscount: [], fine: [], waive: [] };
    for (const r of rules as any[]) if (r._id?.label && out[r._id.kind]) out[r._id.kind].push(r._id.label);
    for (const r of changes as any[]) {
      const k = r._id?.kind === 'discount' ? 'billDiscount' : r._id?.kind;
      if (r._id?.label && out[k]) out[k].push(r._id.label);
    }
    for (const k of Object.keys(out)) out[k] = [...new Set(out[k])].slice(0, 12);
    return out;
  }

  // ───────────────────────── undo ─────────────────────────

  async undo(schoolCode: string, id: string, user?: ActivityUser) {
    const Activity = await this.model(schoolCode);
    const a: any = await Activity.findById(id);
    if (!a) throw new NotFoundException('Activity not found');
    if (a.undoneAt) throw new BadRequestException('This was already undone');
    const u = a.undo;
    if (!u) throw new BadRequestException('This action cannot be undone here');

    let result: any = {};
    switch (u.kind) {
      case 'payment': result = await this.undoPayments(schoolCode, u.receipts || []); break;
      case 'bill_change': result = await this.undoBillChange(schoolCode, u.feeId, u.changeId); break;
      case 'adj_create': result = await this.undoAdjCreate(schoolCode, u.ids || []); break;
      case 'adj_update': result = await this.adjustments.update(schoolCode, u.id, { ...u.before, applyToUnpaid: true } as any); break;
      case 'adj_stop': result = await this.adjustments.update(schoolCode, u.id, { isActive: true } as any); break;
      case 'plan_update': result = await this.fees.updateFeeStructure(u.id, u.before, schoolCode); break;
      default: throw new BadRequestException('This action cannot be undone here');
    }

    a.undoneAt = new Date();
    a.undoneByName = await this.userName(schoolCode, user);
    await a.save();
    await this.record(schoolCode, user, {
      type: 'undo', title: `Undid: ${a.title}`, studentId: a.student, studentLabel: a.student ? undefined : a.studentName,
      className: a.className, feeIds: a.feeIds, amount: a.amount,
    });
    return { undone: true, title: a.title, ...this.summary(result) };
  }

  private summary(r: any) {
    if (!r || typeof r !== 'object') return {};
    const out: any = {};
    for (const k of ['billsUpdated', 'billsRemoved', 'removed', 'reversed']) if (r[k] !== undefined) out[k] = r[k];
    return out;
  }

  /** Take back payments by receipt number (one receipt can cover several bills). */
  private async undoPayments(schoolCode: string, receipts: { feeId: string; receiptNumber: string }[]) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    let reversed = 0;
    for (const r of receipts) {
      const fee: any = await Fee.findById(oid(r.feeId));
      if (!fee) continue;
      const before = fee.payments.length;
      fee.payments = fee.payments.filter((p: any) => p.receiptNumber !== r.receiptNumber);
      if (fee.payments.length === before) continue;
      fee.paidAmount = round2(fee.payments.reduce((t: number, p: any) => t + (Number(p.amount) || 0), 0));
      fee.balanceAmount = round2(Math.max(0, (Number(fee.netAmount) || 0) - fee.paidAmount));
      if (fee.status === FeeStatus.PAID || fee.status === FeeStatus.PARTIAL) fee.status = FeeStatus.PENDING;
      fee.status = statusFor(fee);
      if (!fee.payments.length) { fee.markedPaidBy = undefined; fee.markedPaidAt = undefined; }
      fee.markModified('payments');
      await fee.save();
      reversed++;
    }
    if (!reversed) throw new BadRequestException('Those payments were already removed');
    return { reversed };
  }

  /** Take back a one-off discount, fine or waive on a bill. */
  private async undoBillChange(schoolCode: string, feeId: string, changeId: string) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    const fee: any = await Fee.findById(oid(feeId));
    if (!fee) throw new NotFoundException('Bill not found');
    const entry = (fee.changeLog || []).find((c: any) => c.id === changeId);
    if (!entry) throw new BadRequestException('That change was already removed');
    const isLate = entry.late || (entry.type === 'fine' && String(entry.reason || '').startsWith('Late fee'));
    if (isLate) {
      // taking back a late fee removes all of it from this bill, and this bill gets no more late fees
      const lateEntries = (fee.changeLog || []).filter((c: any) => c.late || (c.type === 'fine' && String(c.reason || '').startsWith('Late fee')));
      const total = round2(lateEntries.reduce((a: number, c: any) => a + (Number(c.amount) || 0), 0));
      fee.fine = round2(Math.max(0, (Number(fee.fine) || 0) - total));
      fee.changeLog = fee.changeLog.filter((c: any) => !lateEntries.includes(c));
      fee.lateFee = { ...(fee.lateFee || {}), amount: 0, stopped: true, stoppedAt: new Date() };
      fee.markModified('lateFee');
    } else {
      if (entry.type === 'fine') fee.fine = round2(Math.max(0, (Number(fee.fine) || 0) - entry.amount));
      else fee.discount = round2(Math.max(0, (Number(fee.discount) || 0) - entry.amount));
      fee.changeLog = fee.changeLog.filter((c: any) => c.id !== changeId);
    }
    fee.netAmount = round2(Math.max(0, (Number(fee.totalAmount) || 0) - (Number(fee.discount) || 0) + (Number(fee.fine) || 0)));
    fee.balanceAmount = round2(Math.max(0, fee.netAmount - (Number(fee.paidAmount) || 0)));
    if (fee.status === FeeStatus.WAIVED && fee.balanceAmount > 0) fee.status = FeeStatus.PENDING;
    fee.status = statusFor(fee);
    fee.markModified('changeLog');
    await fee.save();
    return { billsUpdated: 1 };
  }

  /** Remove discounts / waivers / extras that were just added, and recalculate those students' unpaid bills. */
  private async undoAdjCreate(schoolCode: string, ids: string[]) {
    const Adj = await this.tenantDb.getTenantModel<any>(schoolCode, 'FeeAdjustment');
    const rules: any[] = await Adj.find({ _id: { $in: ids.map(oid).filter(Boolean) } }).lean();
    if (!rules.length) throw new BadRequestException('Those were already removed');
    await Adj.deleteMany({ _id: { $in: rules.map(r => r._id) } });
    let billsUpdated = 0;
    const done = new Set<string>();
    for (const r of rules) {
      const key = `${r.student}:${r.academicYear}`;
      if (done.has(key)) continue;
      done.add(key);
      billsUpdated += await this.adjustments.refreshStudent(schoolCode, String(r.student), String(r.academicYear));
    }
    return { removed: rules.length, billsUpdated };
  }
}
