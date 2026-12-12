import { Types } from 'mongoose';
import { FeeAdjustmentsService } from './fee-adjustments.service';

const oid = () => new Types.ObjectId();
const comps = () => [{ name: 'Tuition', amount: 2000 }, { name: 'Exam', amount: 500 }];
const mkFee = (month: number, extra: any = {}) => ({
  _id: oid(), feeComponents: comps(), totalAmount: 2500, discount: 0, fine: 0, netAmount: 2500, paidAmount: 0,
  balanceAmount: 2500, status: 'pending', dueDate: new Date(2026, month, 10), save: jest.fn().mockResolvedValue(true), ...extra,
});

function setup(rules: any[], fees: any[]) {
  const Adj: any = {
    find: jest.fn().mockReturnValue({ lean: () => Promise.resolve(rules) }),
    updateOne: jest.fn().mockImplementation((q: any, u: any) => { const r = rules.find(x => String(x._id) === String(q._id)); if (r) Object.assign(r, u); return Promise.resolve(); }),
    insertMany: jest.fn().mockImplementation((docs: any[]) => { docs.forEach(d => rules.push({ _id: oid(), ...d })); return Promise.resolve(docs); }),
  };
  const Fee: any = { find: jest.fn().mockReturnValue({ sort: () => Promise.resolve(fees) }) };
  const Student: any = { find: jest.fn().mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) }) };
  const tenantDb: any = { getTenantModel: jest.fn((_: string, name: string) => Promise.resolve({ FeeAdjustment: Adj, Fee, Student }[name])) };
  return { svc: new FeeAdjustmentsService(tenantDb), Adj };
}

describe('FeeAdjustmentsService', () => {
  const student = String(oid()), year = String(oid());

  it('adds a sibling discount and updates every unpaid bill from its start month', async () => {
    const fees = [mkFee(9), mkFee(10), mkFee(11)];
    const { svc } = setup([], fees);
    const r = await svc.create('SCH', {
      studentIds: [student], academicYear: year, kind: 'discount', valueType: 'percent', value: 10,
      feeHeads: ['Tuition'], label: 'Sibling discount', startDate: new Date(2026, 10, 1).toISOString(),
    } as any, String(oid()));
    expect(r).toMatchObject({ created: 1, billsUpdated: 2 });
    expect(fees.map(f => f.netAmount)).toEqual([2500, 2300, 2300]);
  });

  it('"next bill only" is used once, on the earliest unpaid bill', async () => {
    const fees = [mkFee(10), mkFee(11)];
    const rules: any[] = [];
    const { svc } = setup(rules, fees);
    await svc.create('SCH', { studentIds: [student], academicYear: year, kind: 'extra', valueType: 'amount', value: 400, label: 'Late admission', repeat: 'once', startDate: new Date(2026, 9, 1).toISOString() } as any);
    expect(fees.map(f => f.totalAmount)).toEqual([2900, 2500]);
    expect(String(rules[0].usedOnFee)).toBe(String(fees[0]._id));
  });

  it('rejects a discount of 0 or over 100%', async () => {
    const { svc } = setup([], []);
    await expect(svc.create('S', { studentIds: [student], academicYear: year, kind: 'discount', valueType: 'percent', value: 150, label: 'x' } as any)).rejects.toThrow('100%');
    await expect(svc.create('S', { studentIds: [student], academicYear: year, kind: 'discount', valueType: 'amount', value: 0, label: 'x' } as any)).rejects.toThrow('greater than 0');
  });
});
