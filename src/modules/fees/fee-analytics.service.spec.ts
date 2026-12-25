import { FeeAnalyticsService } from './fee-analytics.service';

describe('FeeAnalyticsService', () => {
  const facet = {
    summary: [{ billed: 100000, collected: 62000, outstanding: 38000, discount: 2000, fine: 500, invoices: 40, students: 20 }],
    overdue: [{ amount: 15000, count: 6, students: 5 }],
    byStatus: [{ _id: 'paid', count: 20, amount: 60000, outstanding: 0 }, { _id: 'partial', count: 5, amount: 20000, outstanding: 8000 }],
    byGroup: [
      { _id: '64b000000000000000000002', billed: 40000, collected: 30000, outstanding: 10000, students: 8 },
      { _id: '64b000000000000000000001', billed: 60000, collected: 32000, outstanding: 28000, students: 12 },
    ],
    byComponent: [{ _id: 'Tuition', billed: 75000 }, { _id: 'Transport', billed: 25000 }],
    byPeriodType: [{ _id: 'monthly', billed: 100000, collected: 62000, count: 40 }],
    aging: [{ _id: 0, amount: 5000, count: 2 }, { _id: 91, amount: 4000, count: 1 }, { _id: '90+', amount: 6000, count: 3 }],
    paymentsByMonth: [] as any[],
    billedByMonth: [] as any[],
    byMethod: [{ _id: 'cash', amount: 40000, count: 30 }, { _id: 'online', amount: 22000, count: 12 }],
  };

  const make = (lastAgg: { pipeline?: any } = {}) => {
    const fee = { aggregate: (p: any) => { lastAgg.pipeline = p; return { allowDiskUse: () => Promise.resolve([facet]) }; } };
    const cls = { find: () => ({ select: () => ({ lean: () => Promise.resolve([
      { _id: '64b000000000000000000001', name: 'Class 10' }, { _id: '64b000000000000000000002', name: 'Class 2' }]) }) }) };
    const tenantDb: any = { getTenantModel: async (_c: string, name: string) => (name === 'Fee' ? fee : cls) };
    return new FeeAnalyticsService(tenantDb);
  };

  it('builds summary, rate and overdue figures', async () => {
    const r = await make().getAnalytics('GVS', { tz: 'Asia/Riyadh' });
    expect(r.summary.collectionRate).toBe(62);
    expect(r.summary.overdue).toBe(15000);
    expect(r.summary.overdueStudents).toBe(5);
    expect(r.timeZone).toBe('Asia/Riyadh');
  });

  it('names classes and sorts them naturally (Class 2 before Class 10)', async () => {
    const r = await make().getAnalytics('GVS');
    expect(r.byGroup.map(g => g.name)).toEqual(['Class 2', 'Class 10']);
    expect(r.byGroup[1].rate).toBe(53.3);
  });

  it('fills every month of the trend, using real payment totals', async () => {
    const svc = make();
    const keys = svc.monthWindow(new Date(), 12, 'UTC');
    facet.paymentsByMonth = [{ _id: keys[11].key, amount: 9000 }, { _id: keys[10].key, amount: 6000 }];
    const r = await svc.getAnalytics('GVS', { months: 12, tz: 'UTC' });
    expect(r.monthly).toHaveLength(12);
    expect(r.monthly[11].collected).toBe(9000);
    expect(r.monthly[0].collected).toBe(0);
    expect(r.summary.collectedThisMonth).toBe(9000);
    expect(r.summary.monthChange).toBe(50);
  });

  it('merges overdue aging buckets and component shares', async () => {
    const r = await make().getAnalytics('GVS');
    expect(r.aging.find(a => a.bucket === '90+ days')).toEqual({ bucket: '90+ days', amount: 10000, count: 4 });
    expect(r.byComponent[0]).toEqual({ name: 'Tuition', billed: 75000, share: 75 });
  });

  it('groups by section when a class is selected', async () => {
    const holder: any = {};
    await make(holder).getAnalytics('GVS', { classId: '64b000000000000000000001' });
    expect(holder.pipeline[0].$match.class).toBeDefined();
    expect(holder.pipeline.find((st: any) => st.$facet).$facet.byGroup[0].$group._id).toEqual({ $ifNull: ['$section', 'No section'] });
  });

  it('falls back to UTC for an invalid time zone and handles month rollover', () => {
    expect(FeeAnalyticsService.safeTimeZone('Not/AZone')).toBe('UTC');
    const w = make().monthWindow(new Date('2026-02-15T12:00:00Z'), 3, 'UTC');
    expect(w.map(k => k.key)).toEqual(['2025-12', '2026-01', '2026-02']);
  });
});
