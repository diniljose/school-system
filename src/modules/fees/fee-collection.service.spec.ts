import { Types } from 'mongoose';
import { FeeCollectionService } from './fee-collection.service';

const bill = (month: number, net: number, paid = 0) => ({
  _id: new Types.ObjectId(), periodLabel: `M${month}`, netAmount: net, paidAmount: paid, balanceAmount: net - paid,
  status: paid ? 'partial' : 'pending', dueDate: new Date(2026, month, 10), payments: [] as any[],
  markModified: jest.fn(), save: jest.fn().mockResolvedValue(true),
});

function setup(bills: any[]) {
  const Fee: any = { find: jest.fn().mockReturnValue({ sort: () => Promise.resolve(bills) }), updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
  const tenantDb: any = { getTenantModel: jest.fn().mockResolvedValue(Fee) };
  const fees: any = { nextReceiptNumber: jest.fn().mockResolvedValue('FEE-20261212-0007') };
  return new FeeCollectionService(tenantDb, fees);
}

describe('FeeCollectionService.collect', () => {
  const studentId = String(new Types.ObjectId());

  it('pays the oldest bills first with one receipt number', async () => {
    const bills = [bill(9, 2500, 1000), bill(10, 2500), bill(11, 2500)];
    const r = await setup(bills).collect('SCH', { studentId, amount: 3000, method: 'cash' } as any, String(new Types.ObjectId()));
    expect(r.allocations.map(a => a.amount)).toEqual([1500, 1500]);
    expect(bills[0]).toMatchObject({ paidAmount: 2500, balanceAmount: 0, status: 'paid' });
    expect(bills[1]).toMatchObject({ paidAmount: 1500, balanceAmount: 1000, status: 'partial' });
    expect(bills[2].payments).toHaveLength(0);
    expect(bills[0].payments[0].receiptNumber).toBe('FEE-20261212-0007');
    expect(bills[1].payments[0].receiptNumber).toBe('FEE-20261212-0007');
    expect(r.dueAfter).toBe(3500);
  });

  it('refuses more than what is due', async () => {
    await expect(setup([bill(10, 500)]).collect('S', { studentId, amount: 600, method: 'cash' } as any)).rejects.toThrow('more than what is due');
  });

  it('says so when nothing is due', async () => {
    await expect(setup([]).collect('S', { studentId, amount: 10, method: 'cash' } as any)).rejects.toThrow('Nothing is due');
  });

  it('stops when the bill changed underneath (another payment at the same moment)', async () => {
    const bills = [bill(10, 2500)];
    const Fee: any = { find: jest.fn().mockReturnValue({ sort: () => Promise.resolve(bills) }), updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }) };
    const svc = new FeeCollectionService({ getTenantModel: jest.fn().mockResolvedValue(Fee) } as any, { nextReceiptNumber: jest.fn().mockResolvedValue('R1') } as any);
    await expect(svc.collect('S', { studentId, amount: 100, method: 'cash' } as any)).rejects.toThrow('Someone else just took a payment');
  });

  it('takes payments for the same student one after another', async () => {
    const order: string[] = [];
    const Fee: any = {
      find: jest.fn().mockImplementation(() => ({ sort: () => { order.push('read'); return Promise.resolve([bill(10, 2500)]); } })),
      updateOne: jest.fn().mockImplementation(async () => { await new Promise(r => setTimeout(r, 5)); order.push('write'); return { modifiedCount: 1 }; }),
    };
    const svc = new FeeCollectionService({ getTenantModel: jest.fn().mockResolvedValue(Fee) } as any, { nextReceiptNumber: jest.fn().mockResolvedValue('R1') } as any);
    await Promise.all([1, 2, 3].map(() => svc.collect('S', { studentId, amount: 100, method: 'cash' } as any)));
    expect(order).toEqual(['read', 'write', 'read', 'write', 'read', 'write']);
  });
});
