import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { FeeSetupService } from './fee-setup.service';
import { BillingCycle, FeeComponentPricingType } from '../../database/schemas/fee-structure.schema';
import { BulkCreateFeeStructuresDto } from './dto/fee-setup.dto';

const id = (n: number) => `64b0000000000000000000${String(n).padStart(2, '0')}`;

/** Minimal chainable query stub */
const q = (value: any) => {
  const o: any = { select: () => o, sort: () => o, populate: () => o, lean: () => Promise.resolve(value) };
  return o;
};

describe('FeeSetupService', () => {
  const classes = [
    { _id: id(1), name: 'Class 1', grade: 1 },
    { _id: id(2), name: 'Class 2', grade: 2 },
    { _id: id(3), name: 'Class 3', grade: 3 },
  ];

  const make = (opts: { existing?: any[] } = {}) => {
    const created: any[] = [];
    const updated: any[] = [];
    const generated: any[] = [];
    const models: Record<string, any> = {
      FeeStructure: { find: () => q(opts.existing || []) },
      Class: { find: () => q(classes) },
      AcademicYear: { findById: () => q({ _id: id(90), name: '2026-27' }) },
    };
    const tenantDb: any = { getTenantModel: async (_c: string, n: string) => models[n] };
    const fees: any = {
      createFeeStructure: async (dto: any) => { created.push(dto); return { _id: id(50 + created.length), billingCycle: dto.billingCycle }; },
      updateFeeStructure: async (sid: string, dto: any) => { updated.push({ sid, dto }); return { _id: sid, billingCycle: dto.billingCycle }; },
      generateFeesFromStructure: async (dto: any) => { generated.push(dto); return { totalSuccess: 40, errors: [{ error: 'Fee already exists for this period' }] }; },
    };
    return { svc: new FeeSetupService(tenantDb, fees), created, updated, generated };
  };

  const base: any = {
    academicYear: id(90),
    allClasses: true,
    billingCycle: BillingCycle.MONTHLY,
    components: [{ name: 'Tuition', amount: 2000 }, { name: 'Bus', pricingType: FeeComponentPricingType.DISTANCE_TIERED, distanceTiers: [{ maxDistanceKm: null, amount: 800 }] }],
  };

  it('creates one plan per class with readable names', async () => {
    const { svc, created } = make();
    const r = await svc.bulkCreate(base, 'GVS', id(99));
    expect(r.created).toBe(3);
    expect(created.map(c => c.name)).toEqual(['Class 1 fees 2026-27', 'Class 2 fees 2026-27', 'Class 3 fees 2026-27']);
    expect(created[0].dueDays).toEqual([10]);
  });

  it('applies per-class amounts but never overrides distance-based bus fees', async () => {
    const { svc, created } = make();
    await svc.bulkCreate({ ...base, classOverrides: [{ classId: id(3), amounts: { Tuition: 3500, Bus: 1 } }] }, 'GVS', id(99));
    expect(created[2].components[0].amount).toBe(3500);
    expect(created[2].components[1].amount).toBeUndefined();
    expect(created[0].components[0].amount).toBe(2000);
  });

  it('skips classes that already have a plan, or updates them when asked', async () => {
    const existing = [{ _id: id(70), class: id(2) }];
    const a = make({ existing });
    const r1 = await a.svc.bulkCreate(base, 'GVS', id(99));
    expect([r1.created, r1.skipped]).toEqual([2, 1]);

    const b = make({ existing });
    const r2 = await b.svc.bulkCreate({ ...base, ifExists: 'replace' }, 'GVS', id(99));
    expect([r2.created, r2.updated]).toEqual([2, 1]);
    expect(b.updated[0].sid).toBe(id(70));
  });

  it('generates the current period right after creating when asked', async () => {
    const { svc, generated } = make();
    const r = await svc.bulkCreate({ ...base, generate: 'current' }, 'GVS', id(99));
    expect(generated).toHaveLength(3);
    expect(generated[0].periodNumber).toBe(new Date().getMonth() + 1);
    expect(r.feesGenerated).toBe(120);
  });

  it('works out the current period for every billing cycle', () => {
    const d = new Date(2026, 7, 15); // 15 Aug
    expect(FeeSetupService.currentPeriod(BillingCycle.MONTHLY, d)).toBe(8);
    expect(FeeSetupService.currentPeriod(BillingCycle.QUARTERLY, d)).toBe(3);
    expect(FeeSetupService.currentPeriod(BillingCycle.HALF_YEARLY, d)).toBe(2);
    expect(FeeSetupService.currentPeriod(BillingCycle.YEARLY, d)).toBe(1);
  });

  it('scales and rounds amounts for a new year', () => {
    expect(FeeSetupService.scale(2000, 5, 50)).toBe(2100);
    expect(FeeSetupService.scale(1999, 7, 10)).toBe(2140);
    expect(FeeSetupService.scale(500, -100, 1)).toBe(0);
  });

  it('validates the request (needs components, valid cycle, due day 1-28)', () => {
    const bad = plainToInstance(BulkCreateFeeStructuresDto, { academicYear: id(90), billingCycle: 'weekly', components: [], dueDay: 31 });
    expect(validateSync(bad).map(e => e.property).sort()).toEqual(['billingCycle', 'components', 'dueDay']);
    const ok = plainToInstance(BulkCreateFeeStructuresDto, { ...base, dueDay: 5, generate: 'all', ifExists: 'skip' });
    expect(validateSync(ok)).toHaveLength(0);
  });

  describe('automatic billing dates', () => {
    const start = new Date(2026, 3, 1);   // 1 Apr 2026
    const end = new Date(2027, 2, 31);    // 31 Mar 2027
    const ym = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}`;

    it('counts periods from the start of the academic year', () => {
      expect(FeeSetupService.billingPoints('half_yearly', start, end).map(ym)).toEqual(['2026-4', '2026-10']);
      expect(FeeSetupService.billingPoints('yearly', start, end).map(ym)).toEqual(['2026-4']);
      expect(FeeSetupService.billingPoints('quarterly', start, end).map(ym)).toEqual(['2026-4', '2026-7', '2026-10', '2027-1']);
      expect(FeeSetupService.billingPoints('monthly', start, end)).toHaveLength(12);
    });

    it('bills only the latest due period unless past periods are asked for', () => {
      const now = new Date(2026, 11, 12);
      expect(FeeSetupService.duePoints('monthly', start, end, now).map(ym)).toEqual(['2026-12']);
      expect(FeeSetupService.duePoints('monthly', start, end, now, true)).toHaveLength(9);
      expect(FeeSetupService.duePoints('half_yearly', start, end, now).map(ym)).toEqual(['2026-10']);
      // a yearly plan made in January is still the one April bill, never a second one
      expect(FeeSetupService.duePoints('yearly', start, end, new Date(2027, 0, 5)).map(ym)).toEqual(['2026-4']);
    });

    it('bills nothing before the year starts or after it ends', () => {
      expect(FeeSetupService.duePoints('monthly', start, end, new Date(2026, 2, 20))).toEqual([]);
      expect(FeeSetupService.duePoints('monthly', start, end, new Date(2027, 3, 2))).toEqual([]);
    });

    it('billPlan passes the period, calendar year and a due date in that period', async () => {
      const generate = jest.fn().mockResolvedValue({ totalSuccess: 40, errors: [{ error: 'Fee already exists for this period' }] });
      const svc = new FeeSetupService({} as any, { generateFeesFromStructure: generate } as any);
      const r = await svc.billPlan(
        { _id: 'p1', billingCycle: 'half_yearly', dueDays: [10], isActive: true },
        { startDate: start, endDate: end }, 'SCH', 'u1', { now: new Date(2026, 11, 12) });
      expect(r).toEqual({ created: 40, issues: 0, periods: 1 });
      const arg = generate.mock.calls[0][0];
      expect(arg).toMatchObject({ periodType: 'half_yearly', periodNumber: 2, year: 2026 });
      expect(ym(arg.dueDate)).toBe('2026-10');
      expect(arg.dueDate.getDate()).toBe(10);
    });

    it('treats an empty class as nothing to bill', async () => {
      const generate = jest.fn().mockRejectedValue(new Error('No students found in this class/section'));
      const svc = new FeeSetupService({} as any, { generateFeesFromStructure: generate } as any);
      await expect(svc.billPlan({ _id: 'p', billingCycle: 'monthly', dueDays: [5] }, { startDate: start, endDate: end }, 'S', 'u', { now: new Date(2026, 5, 3) }))
        .resolves.toEqual({ created: 0, issues: 0, periods: 0 });
    });
  });
});
