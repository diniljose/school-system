import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeeStatus } from '../../common/enums/student-status.enum';
import { statusFor } from './fee-adjustments.util';

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const DAY = 86_400_000;

/** A fee plan's late fee, exactly as the school set it. */
export interface LateRule {
  value: number;                         // a % or an amount
  type: 'percent' | 'fixed';
  repeat: 'once' | 'monthly' | 'daily';
  graceDays: number;                     // days after the due date before anything is added
  max: number;                           // most it can add up to on one bill; 0 = no limit
}

export function ruleOf(plan: any): LateRule {
  return {
    value: Math.max(0, Number(plan?.lateFeePenalty) || 0),
    type: plan?.lateFeeType === 'fixed' ? 'fixed' : 'percent',
    repeat: plan?.lateFeeRepeat === 'monthly' || plan?.lateFeeRepeat === 'daily' ? plan.lateFeeRepeat : 'once',
    graceDays: Math.max(0, Number(plan?.gracePeriodDays) || 0),
    max: Math.max(0, Number(plan?.lateFeeMax) || 0),
  };
}

/**
 * How much late fee a bill should carry after `daysLate` days, for `owed` (the amount still owed when
 * it first became late). Simple, not compounding:
 *  - once:    one charge, the day after the grace days end
 *  - monthly: one charge then, and one more every 30 days it stays unpaid
 *  - daily:   one charge for each day after the grace days
 * A % is always taken of `owed`, never of earlier late fees. `max` caps the total.
 */
export function lateFeeFor(rule: LateRule, owed: number, daysLate: number): { charges: number; amount: number; capped: boolean } {
  if (rule.value <= 0 || daysLate <= rule.graceDays) return { charges: 0, amount: 0, capped: false };
  const past = daysLate - rule.graceDays;
  const charges = rule.repeat === 'once' ? 1 : rule.repeat === 'monthly' ? Math.floor((past - 1) / 30) + 1 : past;
  const each = rule.type === 'fixed' ? rule.value : round2(owed * rule.value / 100);
  let amount = round2(each * charges);
  const capped = rule.max > 0 && amount >= rule.max;
  if (capped) amount = round2(rule.max);
  return { charges, amount, capped };
}

/** Whole days between the due day and today (both as calendar days). */
export function daysLateOf(dueDate: Date, now = new Date()): number {
  const d = new Date(dueDate), t = new Date(now);
  const due = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  return Math.round((today - due) / DAY);
}

/**
 * Adds late fees from the school's own fee plans (nothing built in). Each run brings every late bill
 * up to what it should carry today; it never takes anything off. When staff take a late fee back,
 * the whole late fee is removed and that bill gets no more (`lateFee.stopped`).
 */
@Injectable()
export class FeeLateService {
  private readonly logger = new Logger(FeeLateService.name);
  private checkedAt = new Map<string, number>();

  constructor(
    private readonly tenantDb: TenantDatabaseService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** looked up when needed: the History service itself depends on FeesService, which uses this service */
  private get activity(): { record: (code: string, user: any, e: any) => Promise<any> } | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { FeeActivityService } = require('./fee-activity.service');
      return this.moduleRef.get(FeeActivityService, { strict: false });
    } catch { return null; }
  }

  /** Runs at most every 10 minutes per school unless forced. Returns how many bills changed. */
  async applyLateFees(schoolCode: string, force = false, now = new Date()): Promise<number> {
    if (!schoolCode) return 0;
    const last = this.checkedAt.get(schoolCode) || 0;
    if (!force && Date.now() - last < 10 * 60 * 1000) return 0;
    this.checkedAt.set(schoolCode, Date.now());

    const [Plan, Fee] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'FeeStructure'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
    ]);
    const plans: any[] = await (Plan as any).find({ lateFeePenalty: { $gt: 0 } })
      .select('name lateFeePenalty lateFeeType lateFeeRepeat lateFeeMax gracePeriodDays').lean();
    let changed = 0;
    for (const plan of plans) changed += await this.applyPlan(schoolCode, Fee, plan, now, false);
    if (changed) this.logger.log(`[${schoolCode}] late fees updated on ${changed} bill(s)`);
    return changed;
  }

  /**
   * Right after a fee plan is saved: its unpaid bills follow the new late fee rule at once,
   * up or down (a lowered or removed late fee is taken back off bills that are not paid yet).
   */
  async applyLateFeesForPlan(schoolCode: string, planId: string, now = new Date()): Promise<number> {
    if (!schoolCode || !Types.ObjectId.isValid(planId)) return 0;
    const [Plan, Fee] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'FeeStructure'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
    ]);
    const plan: any = await (Plan as any).findById(planId).select('name lateFeePenalty lateFeeType lateFeeRepeat lateFeeMax gracePeriodDays').lean();
    if (!plan) return 0;
    const n = await this.applyPlan(schoolCode, Fee, plan, now, true);
    if (n) this.logger.log(`[${schoolCode}] plan "${plan.name}" changed: late fees updated on ${n} bill(s)`);
    return n;
  }

  /**
   * Brings each unpaid bill of one plan to the late fee the rule says it should carry by now.
   * `recheck` = the rule itself changed: also look at bills that already carry a late fee, and lower it if needed.
   */
  private async applyPlan(schoolCode: string, Fee: any, plan: any, now: Date, recheck: boolean): Promise<number> {
    const rule = ruleOf(plan);
    if (rule.value <= 0 && !recheck) return 0;
    const dueBefore = new Date(now.getTime() - rule.graceDays * DAY);
    dueBefore.setHours(0, 0, 0, 0);
    const filter: any = {
      feeStructure: plan._id,
      status: { $in: [FeeStatus.PENDING, FeeStatus.PARTIAL, FeeStatus.OVERDUE] },
      'lateFee.stopped': { $ne: true },
    };
    if (recheck) {
      filter.$or = [{ dueDate: { $lt: dueBefore }, balanceAmount: { $gt: 0 } }, { 'lateFee.amount': { $gt: 0 } }];
    } else {
      filter.balanceAmount = { $gt: 0 };
      filter.dueDate = { $lt: dueBefore };
      // a one-time late fee is never looked at again once added
      if (rule.repeat === 'once') filter['lateFee.appliedAt'] = { $exists: false };
    }
    const bills: any[] = await Fee.find(filter);
    let changed = 0;
    for (const fee of bills) {
      const had = fee.lateFee || {};
      const hadAmount = Number(had.amount) || 0;
      const owed = had.on != null ? Number(had.on) : round2(fee.balanceAmount);
      const due = rule.value > 0 ? lateFeeFor(rule, owed, daysLateOf(fee.dueDate, now)) : { charges: 0, amount: 0, capped: false };
      const diff = round2(due.amount - hadAmount);
      if (diff === 0 || (!recheck && diff < 0)) continue;
      const reason = diff > 0
        ? this.reason(rule, due.charges, owed, due.capped)
        : (rule.value > 0 ? `Late fee rule changed: now ${this.reason(rule, due.charges, owed, due.capped).replace(/^Late fee[^:]*: /, '')}` : 'Late fee removed from the fee plan');
      const changeId = new Types.ObjectId().toHexString();
      fee.fine = round2(Math.max(0, (Number(fee.fine) || 0) + diff));
      fee.netAmount = round2(Math.max(0, (Number(fee.totalAmount) || 0) - (Number(fee.discount) || 0) + fee.fine));
      fee.balanceAmount = round2(Math.max(0, fee.netAmount - (Number(fee.paidAmount) || 0)));
      fee.status = statusFor(fee, now);
      fee.changeLog = [...(fee.changeLog || []), { id: changeId, type: 'fine', amount: diff, reason, at: now, late: true }];
      fee.lateFee = due.amount > 0
        ? { type: rule.type, value: rule.value, repeat: rule.repeat, max: rule.max, graceDays: rule.graceDays,
            on: owed, charges: due.charges, amount: due.amount, capped: due.capped, plan: plan._id,
            appliedAt: had.appliedAt || now, lastAt: now }
        : { ...had, amount: 0, charges: 0, capped: false, lastAt: now, removedAt: now };
      fee.markModified('changeLog');
      fee.markModified('lateFee');
      await fee.save();
      changed++;
      // the fees History tab gets the first charge, the limit being reached, and rule changes (not every daily step)
      if (!had.appliedAt || due.capped || diff < 0) {
        await this.activity?.record(schoolCode, undefined, {
          type: 'fine', title: diff < 0 ? (due.amount ? 'Late fee lowered' : 'Late fee removed') : had.appliedAt ? 'Late fee reached its limit' : 'Late fee added',
          detail: `${fee.periodLabel || ''} · ${reason}`, studentId: String(fee.student), feeIds: [fee._id], amount: diff,
          undo: { kind: 'bill_change', feeId: String(fee._id), changeId },
        }).catch(() => null);
      }
    }
    return changed;
  }

  private reason(r: LateRule, charges: number, owed: number, capped: boolean): string {
    const what = r.type === 'percent' ? `${r.value}% of ${owed} owed` : `${r.value}`;
    const how = r.repeat === 'once' ? `Late fee: ${what}`
      : r.repeat === 'monthly' ? `Late fee, month ${charges}: ${what} each month`
      : `Late fee, day ${charges}: ${what} each day`;
    return capped ? `${how} (limit of ${r.max} reached)` : how;
  }
}
