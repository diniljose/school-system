import { Injectable, Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';

export interface FeeAnalyticsOptions {
  classId?: string;
  academicYearId?: string;
  /** How many months the trend covers (3-24). */
  months?: number;
  /** IANA time zone used to bucket payments by month, e.g. "Asia/Riyadh". */
  tz?: string;
}

const MS_DAY = 86_400_000;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Fee analytics computed inside MongoDB (one $facet query), so the dashboard
 * stays fast no matter how many fee records a school has.
 *
 * Money fields used: netAmount (billed after discount/fine), paidAmount,
 * balanceAmount, payments[] (actual receipts with date + method),
 * feeComponents[] (fee heads such as Tuition / Transport).
 */
@Injectable()
export class FeeAnalyticsService {
  private readonly logger = new Logger(FeeAnalyticsService.name);

  constructor(private readonly tenantDb: TenantDatabaseService) {}

  static safeTimeZone(tz?: string): string {
    if (!tz) return 'UTC';
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return tz;
    } catch {
      return 'UTC';
    }
  }

  /** Billed amount of a fee (after discount & fine). */
  static readonly NET = { $ifNull: ['$netAmount', { $ifNull: ['$totalAmount', 0] }] };
  /** Still-owed amount; waived fees owe nothing. */
  static readonly BALANCE = {
    $cond: [
      { $eq: ['$status', 'waived'] },
      0,
      {
        $max: [
          0,
          { $ifNull: ['$balanceAmount', { $subtract: [FeeAnalyticsService.NET, { $ifNull: ['$paidAmount', 0] }] }] },
        ],
      },
    ],
  };
  /**
   * Payment events. Fees marked paid in bulk may have paidAmount but no payment
   * rows; those count as one payment on markedPaidAt / updatedAt.
   */
  static readonly PAY_EVENTS = {
    $cond: [
      { $gt: [{ $size: { $ifNull: ['$payments', []] } }, 0] },
      '$payments',
      {
        $cond: [
          { $gt: [{ $ifNull: ['$paidAmount', 0] }, 0] },
          [{ amount: '$paidAmount', date: { $ifNull: ['$markedPaidAt', '$updatedAt'] }, method: 'unrecorded' }],
          [],
        ],
      },
    ],
  };

  async getAnalytics(schoolCode: string, opts: FeeAnalyticsOptions = {}) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    const tz = FeeAnalyticsService.safeTimeZone(opts.tz);
    const months = Math.min(Math.max(Number(opts.months) || 12, 3), 24);
    const now = new Date();

    const match: any = {};
    if (opts.classId && Types.ObjectId.isValid(opts.classId)) match.class = new Types.ObjectId(opts.classId);
    if (opts.academicYearId && Types.ObjectId.isValid(opts.academicYearId)) {
      match.academicYear = new Types.ObjectId(opts.academicYearId);
    }

    // Month keys for the trend window, in the school's time zone.
    const monthKeys = this.monthWindow(now, months, tz);
    const trendStart = new Date(Date.UTC(monthKeys[0].y, monthKeys[0].m - 1, 1) - 14 * 3600_000); // tz-safe margin
    const NET = FeeAnalyticsService.NET;
    const BAL = FeeAnalyticsService.BALANCE;
    const overdueMatch = { dueDate: { $lt: now }, status: { $nin: ['paid', 'waived'] } };
    const groupKey = opts.classId ? { $ifNull: ['$section', 'No section'] } : '$class';

    const [res] = await Fee.aggregate([
      { $match: match },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                billed: { $sum: NET },
                collected: { $sum: { $ifNull: ['$paidAmount', 0] } },
                outstanding: { $sum: BAL },
                discount: { $sum: { $ifNull: ['$discount', 0] } },
                fine: { $sum: { $ifNull: ['$fine', 0] } },
                invoices: { $sum: 1 },
                students: { $addToSet: '$student' },
              },
            },
            { $project: { _id: 0, billed: 1, collected: 1, outstanding: 1, discount: 1, fine: 1, invoices: 1, students: { $size: '$students' } } },
          ],
          overdue: [
            { $match: overdueMatch },
            { $group: { _id: null, amount: { $sum: BAL }, count: { $sum: 1 }, students: { $addToSet: '$student' } } },
            { $project: { _id: 0, amount: 1, count: 1, students: { $size: '$students' } } },
          ],
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: NET }, outstanding: { $sum: BAL } } },
          ],
          byGroup: [
            { $group: { _id: groupKey, billed: { $sum: NET }, collected: { $sum: { $ifNull: ['$paidAmount', 0] } }, outstanding: { $sum: BAL }, students: { $addToSet: '$student' } } },
            { $project: { billed: 1, collected: 1, outstanding: 1, students: { $size: '$students' } } },
          ],
          byComponent: [
            { $unwind: '$feeComponents' },
            {
              $group: {
                _id: { $ifNull: ['$feeComponents.name', 'Other'] },
                billed: { $sum: { $subtract: [{ $ifNull: ['$feeComponents.amount', 0] }, { $ifNull: ['$feeComponents.discount', 0] }] } },
              },
            },
            { $sort: { billed: -1 } },
            { $limit: 12 },
          ],
          byPeriodType: [
            { $group: { _id: { $ifNull: ['$periodType', 'monthly'] }, billed: { $sum: NET }, collected: { $sum: { $ifNull: ['$paidAmount', 0] } }, count: { $sum: 1 } } },
          ],
          aging: [
            { $match: overdueMatch },
            { $project: { bal: BAL, days: { $divide: [{ $subtract: [now, '$dueDate'] }, MS_DAY] } } },
            { $bucket: { groupBy: '$days', boundaries: [0, 31, 61, 91], default: '90+', output: { amount: { $sum: '$bal' }, count: { $sum: 1 } } } },
          ],
          paymentsByMonth: [
            { $project: { ev: FeeAnalyticsService.PAY_EVENTS } },
            { $unwind: '$ev' },
            { $match: { 'ev.date': { $gte: trendStart } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$ev.date', timezone: tz } }, amount: { $sum: { $ifNull: ['$ev.amount', 0] } }, count: { $sum: 1 } } },
          ],
          billedByMonth: [
            { $match: { dueDate: { $gte: trendStart } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$dueDate', timezone: tz } }, billed: { $sum: NET }, outstanding: { $sum: BAL } } },
          ],
          byMethod: [
            { $project: { ev: FeeAnalyticsService.PAY_EVENTS } },
            { $unwind: '$ev' },
            { $group: { _id: { $toLower: { $ifNull: ['$ev.method', 'unrecorded'] } }, amount: { $sum: { $ifNull: ['$ev.amount', 0] } }, count: { $sum: 1 } } },
            { $sort: { amount: -1 } },
          ],
        },
      },
    ]).allowDiskUse(true);

    const s = res?.summary?.[0] || { billed: 0, collected: 0, outstanding: 0, discount: 0, fine: 0, invoices: 0, students: 0 };
    const od = res?.overdue?.[0] || { amount: 0, count: 0, students: 0 };

    // Monthly trend (fill missing months with zeros)
    const pay = new Map<string, number>((res?.paymentsByMonth || []).map((r: any) => [r._id, r.amount]));
    const bil = new Map<string, any>((res?.billedByMonth || []).map((r: any) => [r._id, r]));
    const monthly = monthKeys.map(({ key, y, m }) => ({
      key,
      label: `${MONTH_NAMES[m - 1]} ${String(y).slice(2)}`,
      collected: this.round(pay.get(key) || 0),
      billed: this.round(bil.get(key)?.billed || 0),
      outstanding: this.round(bil.get(key)?.outstanding || 0),
    }));
    const thisMonth = monthly[monthly.length - 1]?.collected || 0;
    const lastMonth = monthly[monthly.length - 2]?.collected || 0;

    // Group names (classes or sections)
    let groups = (res?.byGroup || []).map((g: any) => ({ id: g._id ? String(g._id) : '', ...g }));
    if (!opts.classId) {
      const ids = groups.map((g: any) => g.id).filter((id: string) => Types.ObjectId.isValid(id));
      const names = new Map<string, string>();
      if (ids.length) {
        try {
          const Class = await this.tenantDb.getTenantModel<any>(schoolCode, 'Class');
          const rows = await Class.find({ _id: { $in: ids } }).select('name grade').lean();
          rows.forEach((c: any) => names.set(String(c._id), c.name || `Grade ${c.grade}`));
        } catch (e: any) {
          this.logger.warn(`Class lookup failed: ${e?.message}`);
        }
      }
      groups = groups.map((g: any) => ({ ...g, name: names.get(g.id) || 'Unassigned' }));
    } else {
      groups = groups.map((g: any) => ({ ...g, name: g.id || 'No section' }));
    }
    const byGroup = groups
      .map((g: any) => ({
        id: g.id,
        name: g.name,
        billed: this.round(g.billed),
        collected: this.round(g.collected),
        outstanding: this.round(g.outstanding),
        students: g.students,
        rate: g.billed > 0 ? this.round((g.collected / g.billed) * 100, 1) : 0,
      }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const componentTotal = (res?.byComponent || []).reduce((t: number, c: any) => t + (c.billed || 0), 0);
    const agingOrder = [0, 31, 61, 91, '90+'];
    const agingLabel: Record<string, string> = { '0': '1–30 days', '31': '31–60 days', '61': '61–90 days', '91': '90+ days', '90+': '90+ days' };
    const agingMap = new Map<string, { amount: number; count: number }>();
    for (const a of res?.aging || []) {
      const label = agingLabel[String(a._id)] || '90+ days';
      const cur = agingMap.get(label) || { amount: 0, count: 0 };
      agingMap.set(label, { amount: cur.amount + a.amount, count: cur.count + a.count });
    }

    return {
      generatedAt: now,
      timeZone: tz,
      groupedBy: opts.classId ? 'section' : 'class',
      summary: {
        billed: this.round(s.billed),
        collected: this.round(s.collected),
        outstanding: this.round(s.outstanding),
        overdue: this.round(od.amount),
        overdueInvoices: od.count,
        overdueStudents: od.students,
        discount: this.round(s.discount),
        fine: this.round(s.fine),
        invoices: s.invoices,
        students: s.students,
        collectionRate: s.billed > 0 ? this.round((s.collected / s.billed) * 100, 1) : 0,
        collectedThisMonth: thisMonth,
        collectedLastMonth: lastMonth,
        monthChange: lastMonth > 0 ? this.round(((thisMonth - lastMonth) / lastMonth) * 100, 1) : null,
      },
      monthly,
      byGroup,
      byStatus: (res?.byStatus || []).map((r: any) => ({ status: r._id || 'pending', count: r.count, amount: this.round(r.amount), outstanding: this.round(r.outstanding) })),
      byComponent: (res?.byComponent || []).map((c: any) => ({ name: c._id, billed: this.round(c.billed), share: componentTotal > 0 ? this.round((c.billed / componentTotal) * 100, 1) : 0 })),
      byPeriodType: (res?.byPeriodType || []).map((p: any) => ({ periodType: p._id, billed: this.round(p.billed), collected: this.round(p.collected), count: p.count })),
      byMethod: (res?.byMethod || []).map((m: any) => ({ method: m._id, amount: this.round(m.amount), count: m.count })),
      aging: agingOrder
        .map(k => agingLabel[String(k)])
        .filter((l, i, arr) => arr.indexOf(l) === i)
        .map(label => ({ bucket: label, amount: this.round(agingMap.get(label)?.amount || 0), count: agingMap.get(label)?.count || 0 })),
    };
  }

  /** The last `n` calendar months (oldest first) in the given time zone. */
  monthWindow(now: Date, n: number, tz: string): { key: string; y: number; m: number }[] {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).formatToParts(now);
    let y = Number(parts.find(p => p.type === 'year')?.value);
    let m = Number(parts.find(p => p.type === 'month')?.value);
    const out: { key: string; y: number; m: number }[] = [];
    for (let i = 0; i < n; i++) {
      out.unshift({ key: `${y}-${String(m).padStart(2, '0')}`, y, m });
      m -= 1;
      if (m === 0) { m = 12; y -= 1; }
    }
    return out;
  }

  private round(v: number, digits = 2): number {
    const f = 10 ** digits;
    return Math.round((Number(v) || 0) * f) / f;
  }
}
