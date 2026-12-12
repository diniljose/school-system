import { FeeStatus } from '../../common/enums/student-status.enum';

export interface AdjustmentRule {
  _id: any;
  kind: 'waiver' | 'discount' | 'extra' | string;
  valueType?: 'percent' | 'amount' | string;
  value?: number;
  feeHeads?: string[];
  label: string;
  repeat?: 'every' | 'once' | string;
  startDate: Date | string;
  endDate?: Date | string | null;
  usedOnFee?: any;
  isActive?: boolean;
}

export interface AdjustmentLine { adjustmentId: any; kind: string; label: string; amount: number }

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const sameHead = (a: string, b: string) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1);

/** The month a bill belongs to (taken from its due date). */
export function billMonth(fee: { dueDate?: any; year?: number; month?: number }): Date {
  if (fee?.dueDate) return monthStart(new Date(fee.dueDate));
  return new Date(Number(fee?.year) || new Date().getFullYear(), Math.max(0, (Number(fee?.month) || 1) - 1), 1);
}

/**
 * Which of a student's rules apply to one bill:
 * active, inside its date range, and for "once" rules only the bill it was used on
 * (or, if not used yet, the earliest eligible unpaid bill — `isFirstEligible`).
 */
export function rulesForBill(rules: AdjustmentRule[], fee: any, isFirstEligible?: (r: AdjustmentRule) => boolean): AdjustmentRule[] {
  const m = billMonth(fee);
  return (rules || []).filter(r => {
    if (r.isActive === false) return false;
    if (m < monthStart(new Date(r.startDate))) return false;
    if (r.endDate && m > new Date(r.endDate)) return false;
    if (r.repeat === 'once') {
      if (r.usedOnFee) return fee?._id != null && String(r.usedOnFee) === String(fee._id);
      return isFirstEligible ? isFirstEligible(r) : true;
    }
    return true;
  });
}

/**
 * Work out what the rules do to a bill's fee heads.
 * Waivers first, then discounts (never more than what is left), then extra charges.
 */
export function computeAdjustments(
  baseComponents: { name: string; amount: number }[],
  rules: AdjustmentRule[],
): { discount: number; extras: { name: string; amount: number; adjustmentId: any }[]; lines: AdjustmentLine[] } {
  const remaining = baseComponents.map(c => Math.max(0, Number(c.amount) || 0));
  const lines: AdjustmentLine[] = [];
  const extras: { name: string; amount: number; adjustmentId: any }[] = [];
  const order = { waiver: 0, discount: 1, extra: 2 } as Record<string, number>;
  const sorted = [...(rules || [])].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));

  const targets = (r: AdjustmentRule) => baseComponents
    .map((c, i) => i)
    .filter(i => !r.feeHeads?.length || r.feeHeads.some(h => sameHead(h, baseComponents[i].name)));

  let discount = 0;
  for (const r of sorted) {
    const idx = targets(r);
    if (r.kind === 'extra') {
      const base = idx.reduce((t, i) => t + (Number(baseComponents[i].amount) || 0), 0);
      const amount = round2(r.valueType === 'percent' ? base * (Number(r.value) || 0) / 100 : Number(r.value) || 0);
      if (amount > 0) {
        extras.push({ name: r.label, amount, adjustmentId: r._id });
        lines.push({ adjustmentId: r._id, kind: 'extra', label: r.label, amount });
      }
      continue;
    }
    const left = idx.reduce((t, i) => t + remaining[i], 0);
    if (left <= 0) continue;
    let want: number;
    if (r.kind === 'waiver') want = left;
    else if (r.valueType === 'percent') {
      const original = idx.reduce((t, i) => t + (Number(baseComponents[i].amount) || 0), 0);
      want = original * Math.min(100, Number(r.value) || 0) / 100;
    } else want = Number(r.value) || 0;
    const take = round2(Math.min(left, want));
    if (take <= 0) continue;
    // reduce the chosen heads in proportion, so later rules see what is left
    let toTake = take;
    idx.forEach((i, k) => {
      const share = k === idx.length - 1 ? toTake : Math.min(remaining[i], round2(take * remaining[i] / left));
      remaining[i] = round2(remaining[i] - share);
      toTake = round2(toTake - share);
    });
    discount = round2(discount + take);
    lines.push({ adjustmentId: r._id, kind: r.kind, label: r.label, amount: take });
  }
  return { discount, extras, lines };
}

/** Status that matches a bill's amounts. A manually waived bill stays waived. */
export function statusFor(fee: { netAmount: number; paidAmount?: number; balanceAmount: number; dueDate?: any; status?: string }, now = new Date()): FeeStatus {
  const paid = Number(fee.paidAmount) || 0;
  if (fee.balanceAmount <= 0) {
    if (fee.status === FeeStatus.WAIVED) return FeeStatus.WAIVED;
    return paid > 0 ? FeeStatus.PAID : FeeStatus.WAIVED;
  }
  if (paid > 0) return FeeStatus.PARTIAL;
  return fee.dueDate && new Date(fee.dueDate) < now ? FeeStatus.OVERDUE : FeeStatus.PENDING;
}

/**
 * Re-apply a student's rules to one bill (works on a plain object or a mongoose doc).
 * One-off discounts and fines that staff added by hand are kept.
 */
export function applyRulesToFee(fee: any, rules: AdjustmentRule[], now = new Date()): any {
  const components = Array.isArray(fee.feeComponents) ? fee.feeComponents : [];
  const base = components.filter((c: any) => !c?.adjustmentId);
  const r = computeAdjustments(base, rules);
  const manualDiscount = Math.max(0, round2((Number(fee.discount) || 0) - (Number(fee.adjustmentDiscount) || 0)));
  const dueDate = fee.dueDate;

  fee.feeComponents = [
    ...base,
    ...r.extras.map(e => ({ name: e.name, amount: e.amount, dueDate, discount: 0, discountReason: '', fine: 0, fineReason: '', adjustmentId: e.adjustmentId })),
  ];
  fee.totalAmount = round2(fee.feeComponents.reduce((t: number, c: any) => t + (Number(c.amount) || 0), 0));
  fee.adjustmentDiscount = r.discount;
  fee.discount = round2(Math.min(fee.totalAmount, manualDiscount + r.discount));
  fee.adjustments = r.lines;
  fee.netAmount = round2(Math.max(0, fee.totalAmount - fee.discount + (Number(fee.fine) || 0)));
  fee.balanceAmount = round2(Math.max(0, fee.netAmount - (Number(fee.paidAmount) || 0)));
  // a waived bill whose waiver was removed becomes payable again
  if (fee.status === FeeStatus.WAIVED && fee.balanceAmount > 0) fee.status = FeeStatus.PENDING;
  fee.status = statusFor(fee, now);
  if (typeof fee.markModified === 'function') {
    fee.markModified('feeComponents');
    fee.markModified('adjustments');
  }
  return fee;
}
