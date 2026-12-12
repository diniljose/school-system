import { applyRulesToFee, computeAdjustments, rulesForBill } from './fee-adjustments.util';

const comps = [{ name: 'Tuition', amount: 2000 }, { name: 'Exam', amount: 300 }, { name: 'Library', amount: 200 }];
const rule = (o: any) => ({ _id: o._id || Math.random().toString(36).slice(2), label: o.label || 'x', startDate: new Date(2026, 3, 1), repeat: 'every', ...o });
const bill = (o: any = {}) => ({
  _id: 'f1', feeComponents: comps.map(c => ({ ...c })), totalAmount: 2500, discount: 0, fine: 0,
  netAmount: 2500, paidAmount: 0, balanceAmount: 2500, status: 'pending', dueDate: new Date(2026, 11, 10), ...o,
});

describe('fee adjustments', () => {
  it('full waiver makes the bill zero and marks it waived', () => {
    const f = applyRulesToFee(bill(), [rule({ kind: 'waiver', label: 'Staff child' })]);
    expect(f).toMatchObject({ discount: 2500, netAmount: 0, balanceAmount: 0, status: 'waived' });
    expect(f.adjustments[0]).toMatchObject({ kind: 'waiver', label: 'Staff child', amount: 2500 });
  });

  it('% discount on Tuition only', () => {
    const r = computeAdjustments(comps, [rule({ kind: 'discount', valueType: 'percent', value: 10, feeHeads: ['tuition'] })]);
    expect(r.discount).toBe(200);
  });

  it('fixed discount never goes below zero, and stacks after a waiver of one head', () => {
    const r = computeAdjustments(comps, [
      rule({ kind: 'discount', valueType: 'amount', value: 5000 }),
      rule({ kind: 'waiver', feeHeads: ['Exam'] }),
    ]);
    expect(r.discount).toBe(2500); // waiver 300 first, then discount takes the remaining 2200
  });

  it('extra charge adds a fee head to the bill', () => {
    const f = applyRulesToFee(bill(), [rule({ _id: 'h', kind: 'extra', valueType: 'amount', value: 1500, label: 'Hostel' })]);
    expect(f.totalAmount).toBe(4000);
    expect(f.feeComponents.at(-1)).toMatchObject({ name: 'Hostel', amount: 1500, adjustmentId: 'h' });
    // recalculating again does not add it twice
    applyRulesToFee(f, [rule({ _id: 'h', kind: 'extra', valueType: 'amount', value: 1500, label: 'Hostel' })]);
    expect(f.totalAmount).toBe(4000);
  });

  it('keeps a one-off discount and fine made by staff when rules change', () => {
    const f = bill({ discount: 100, fine: 50, netAmount: 2450, balanceAmount: 2450 });
    applyRulesToFee(f, [rule({ kind: 'discount', valueType: 'percent', value: 10 })]);
    expect(f).toMatchObject({ adjustmentDiscount: 250, discount: 350, netAmount: 2200 });
    applyRulesToFee(f, []); // rule stopped
    expect(f).toMatchObject({ adjustmentDiscount: 0, discount: 100, netAmount: 2450 });
  });

  it('partly paid bill becomes paid when a waiver covers the rest', () => {
    const f = applyRulesToFee(bill({ paidAmount: 1000, status: 'partial' }), [rule({ kind: 'discount', valueType: 'amount', value: 1500 })]);
    expect(f).toMatchObject({ balanceAmount: 0, status: 'paid' });
  });

  it('removing a waiver makes the bill payable again', () => {
    const f = applyRulesToFee(bill(), [rule({ kind: 'waiver' })]);
    applyRulesToFee(f, [], new Date(2026, 11, 1));
    expect(f).toMatchObject({ netAmount: 2500, balanceAmount: 2500, status: 'pending' });
  });

  it('respects from / until dates and "next bill only"', () => {
    const rules = [
      rule({ _id: 'a', kind: 'discount', startDate: new Date(2027, 0, 1) }),          // starts later
      rule({ _id: 'b', kind: 'discount', endDate: new Date(2026, 9, 31) }),            // already ended
      rule({ _id: 'c', kind: 'discount', repeat: 'once', usedOnFee: 'other' }),        // used on another bill
      rule({ _id: 'd', kind: 'discount' }),
    ];
    expect(rulesForBill(rules, bill()).map(r => r._id)).toEqual(['d']);
  });
});
