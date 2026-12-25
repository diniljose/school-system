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
  /** Fields the fee summary needs from each bill. */
  static readonly SUMMARY_FIELDS = {
    netAmount: 1, totalAmount: 1, discount: 1, fine: 1, paidAmount: 1, balanceAmount: 1, status: 1, student: 1,
    dueDate: 1, class: 1, section: 1, periodType: 1, markedPaidAt: 1, updatedAt: 1,
    'feeComponents.name': 1, 'feeComponents.amount': 1, 'feeComponents.discount': 1,
    'payments.amount': 1, 'payments.date': 1, 'payments.method': 1,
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
      // carry only what the totals use (bills also hold adjustments, remarks, audit fields …):
      // the summary below reads every bill, so smaller rows make it much faster on big schools
      { $project: FeeAnalyticsService.SUMMARY_FIELDS },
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

  /** "YYYY-MM-DD" of a date in the given time zone. */
  static dayKey(d: Date, tz: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  /**
   * Day book (cash book): every receipt between two days, with totals per day
   * and per payment method, so the office can tally the cash drawer.
   */
  async getDayBook(schoolCode: string, opts: { from?: string; to?: string; tz?: string; classId?: string; method?: string; limit?: number } = {}) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    const tz = FeeAnalyticsService.safeTimeZone(opts.tz);
    const isDay = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const today = FeeAnalyticsService.dayKey(new Date(), tz);
    let to = isDay(opts.to) ? opts.to! : today;
    let from = isDay(opts.from) ? opts.from! : to;
    if (from > to) [from, to] = [to, from];
    // keep the range sane (max ~1 year)
    const span = (Date.parse(to) - Date.parse(from)) / MS_DAY;
    if (span > 370) from = new Date(Date.parse(to) - 370 * MS_DAY).toISOString().slice(0, 10);
    // pre-filter with a UTC window widened by a day on each side, then exact match in the school's time zone
    const lo = new Date(Date.parse(from) - MS_DAY);
    const hi = new Date(Date.parse(to) + 2 * MS_DAY);
    const match: any = { 'payments.date': { $gte: lo, $lt: hi } };
    if (opts.classId && Types.ObjectId.isValid(opts.classId)) match.class = new Types.ObjectId(opts.classId);
    const method = (opts.method || '').toLowerCase();
    const limit = Math.min(Math.max(Number(opts.limit) || 500, 1), 2000);

    const [res] = await Fee.aggregate([
      { $match: match },
      { $unwind: '$payments' },
      { $addFields: { day: { $dateToString: { format: '%Y-%m-%d', date: '$payments.date', timezone: tz } }, m: { $toLower: { $ifNull: ['$payments.method', 'cash'] } } } },
      { $match: { day: { $gte: from, $lte: to }, ...(method ? { m: method } : {}) } },
      {
        $facet: {
          days: [
            { $group: { _id: { day: '$day', m: '$m' }, amount: { $sum: '$payments.amount' }, count: { $sum: 1 } } },
          ],
          totals: [{ $group: { _id: null, amount: { $sum: '$payments.amount' }, count: { $sum: 1 }, students: { $addToSet: '$student' } } }],
          receipts: [
            { $sort: { 'payments.date': -1 } },
            { $limit: limit },
            {
              $project: {
                _id: 0, feeId: '$_id', student: 1, class: 1, section: 1, periodLabel: 1, day: 1,
                date: '$payments.date', amount: '$payments.amount', method: '$m',
                receiptNumber: '$payments.receiptNumber', transactionId: '$payments.transactionId', receivedBy: '$payments.receivedBy',
              },
            },
          ],
        },
      },
    ]).allowDiskUse(true);

    const dayMap = new Map<string, any>();
    const methodMap = new Map<string, { method: string; amount: number; count: number }>();
    for (const r of res?.days || []) {
      const d = dayMap.get(r._id.day) || { date: r._id.day, amount: 0, count: 0, byMethod: {} as Record<string, number> };
      d.amount += r.amount; d.count += r.count; d.byMethod[r._id.m] = this.round((d.byMethod[r._id.m] || 0) + r.amount);
      dayMap.set(r._id.day, d);
      const m = methodMap.get(r._id.m) || { method: r._id.m, amount: 0, count: 0 };
      m.amount += r.amount; m.count += r.count; methodMap.set(r._id.m, m);
    }
    const days = [...dayMap.values()].map(d => ({ ...d, amount: this.round(d.amount) })).sort((a, b) => b.date.localeCompare(a.date));

    // names for students, classes and the staff who took the money
    const rows = res?.receipts || [];
    const ids = (k: string): string[] => [...new Set<string>(rows.map((r: any) => String(r[k] || '')).filter((v: string) => Types.ObjectId.isValid(v)))];
    const lookup = async (model: string, list: string[], fields: string) => {
      if (!list.length) return new Map<string, any>();
      try {
        const M = await this.tenantDb.getTenantModel<any>(schoolCode, model);
        const found = await M.find({ _id: { $in: list.map(i => new Types.ObjectId(i)) } }).select(fields).lean();
        return new Map<string, any>(found.map((x: any) => [String(x._id), x]));
      } catch { return new Map<string, any>(); }
    };
    const [stu, cls, usr] = await Promise.all([
      lookup('Student', ids('student'), 'firstName lastName admissionNumber'),
      lookup('Class', ids('class'), 'name'),
      lookup('User', ids('receivedBy'), 'firstName lastName email'),
    ]);
    const receipts = rows.map((r: any) => {
      const st = stu.get(String(r.student)); const u = usr.get(String(r.receivedBy));
      return {
        feeId: String(r.feeId), studentId: r.student ? String(r.student) : null,
        studentName: st ? `${st.firstName || ''} ${st.lastName || ''}`.trim() : '—',
        admissionNumber: st?.admissionNumber || '',
        className: [cls.get(String(r.class))?.name, r.section].filter(Boolean).join(' · '),
        period: r.periodLabel || '', date: r.date, day: r.day, amount: this.round(r.amount), method: r.method,
        receiptNumber: r.receiptNumber || '', transactionId: r.transactionId || '',
        receivedBy: u ? (`${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email) : '',
      };
    });
    const t = res?.totals?.[0] || { amount: 0, count: 0, students: [] };
    return {
      from, to, timeZone: tz,
      total: this.round(t.amount), count: t.count, students: (t.students || []).length,
      byMethod: [...methodMap.values()].map(m => ({ ...m, amount: this.round(m.amount) })).sort((a, b) => b.amount - a.amount),
      days, receipts, receiptsTruncated: t.count > receipts.length,
    };
  }

  /**
   * Extra detail for the Insights tab: where concessions go (by reason),
   * who owes the most, and how many students are fully / partly / not paid.
   */
  async getDetails(schoolCode: string, opts: { academicYearId?: string; classId?: string; top?: number } = {}) {
    const Fee = await this.tenantDb.getTenantModel<any>(schoolCode, 'Fee');
    const match: any = {};
    if (opts.classId && Types.ObjectId.isValid(opts.classId)) match.class = new Types.ObjectId(opts.classId);
    if (opts.academicYearId && Types.ObjectId.isValid(opts.academicYearId)) match.academicYear = new Types.ObjectId(opts.academicYearId);
    const now = new Date();
    const BAL = FeeAnalyticsService.BALANCE;
    const top = Math.min(Math.max(Number(opts.top) || 10, 1), 50);

    const [res] = await Fee.aggregate([
      { $match: match },
      {
        $facet: {
          standing: [
            { $unwind: '$adjustments' },
            { $group: { _id: { kind: '$adjustments.kind', label: '$adjustments.label' }, amount: { $sum: { $abs: { $ifNull: ['$adjustments.amount', 0] } } }, bills: { $sum: 1 }, students: { $addToSet: '$student' } } },
          ],
          oneOff: [
            { $unwind: '$changeLog' },
            { $group: { _id: { kind: '$changeLog.type', label: { $ifNull: ['$changeLog.reason', ''] } }, amount: { $sum: { $ifNull: ['$changeLog.amount', 0] } }, bills: { $sum: 1 }, students: { $addToSet: '$student' } } },
          ],
          topDue: [
            { $match: { status: { $nin: ['paid', 'waived'] }, dueDate: { $lt: now } } },
            { $group: { _id: '$student', due: { $sum: BAL }, bills: { $sum: 1 }, oldest: { $min: '$dueDate' }, class: { $first: '$class' }, section: { $first: '$section' } } },
            { $match: { due: { $gt: 0 } } },
            { $sort: { due: -1 } },
            { $limit: top },
          ],
          students: [
            { $group: { _id: '$student', billed: { $sum: FeeAnalyticsService.NET }, paid: { $sum: { $ifNull: ['$paidAmount', 0] } }, owed: { $sum: BAL } } },
            {
              $group: {
                _id: null,
                fullyPaid: { $sum: { $cond: [{ $lte: ['$owed', 0.004] }, 1, 0] } },
                partly: { $sum: { $cond: [{ $and: [{ $gt: ['$owed', 0.004] }, { $gt: ['$paid', 0] }] }, 1, 0] } },
                notPaid: { $sum: { $cond: [{ $and: [{ $gt: ['$owed', 0.004] }, { $lte: ['$paid', 0] }] }, 1, 0] } },
              },
            },
          ],
        },
      },
    ]).allowDiskUse(true);

    const names: Record<string, string> = { discount: 'Discount', waiver: 'Full waiver', extra: 'Extra charge', fine: 'Fine', waive: 'Bill waived' };
    const rows = [
      ...(res?.standing || []).map((r: any) => ({ source: 'standing', ...r })),
      ...(res?.oneOff || []).map((r: any) => ({ source: 'one-off', ...r })),
    ].map((r: any) => ({
      kind: r._id.kind || 'discount',
      kindLabel: names[r._id.kind] || r._id.kind,
      reason: r._id.label || 'No reason given',
      source: r.source,
      amount: this.round(r.amount),
      bills: r.bills,
      students: (r.students || []).length,
    }));
    // a reason used both as a standing rule and one-off is merged into one line
    const merged = new Map<string, any>();
    for (const r of rows) {
      const k = `${r.kind}|${r.reason.toLowerCase()}`;
      const cur = merged.get(k);
      if (cur) { cur.amount = this.round(cur.amount + r.amount); cur.bills += r.bills; cur.students += r.students; cur.source = 'both'; }
      else merged.set(k, { ...r });
    }
    const concessions = [...merged.values()].sort((a, b) => b.amount - a.amount);
    const given = concessions.filter(c => c.kind !== 'extra' && c.kind !== 'fine').reduce((t, c) => t + c.amount, 0);
    const added = concessions.filter(c => c.kind === 'extra' || c.kind === 'fine').reduce((t, c) => t + c.amount, 0);

    const due = res?.topDue || [];
    const stuIds = due.map((d: any) => d._id).filter(Boolean);
    const clsIds = [...new Set(due.map((d: any) => String(d.class || '')).filter((v: string) => Types.ObjectId.isValid(v)))] as string[];
    let stu = new Map<string, any>(), cls = new Map<string, any>();
    try {
      const [S, C] = await Promise.all([this.tenantDb.getTenantModel<any>(schoolCode, 'Student'), this.tenantDb.getTenantModel<any>(schoolCode, 'Class')]);
      const [a, b] = await Promise.all([
        stuIds.length ? S.find({ _id: { $in: stuIds } }).select('firstName lastName admissionNumber').lean() : [],
        clsIds.length ? C.find({ _id: { $in: clsIds.map(i => new Types.ObjectId(i)) } }).select('name').lean() : [],
      ]);
      stu = new Map((a as any[]).map(x => [String(x._id), x])); cls = new Map((b as any[]).map(x => [String(x._id), x]));
    } catch (e: any) { this.logger.warn(`Name lookup failed: ${e?.message}`); }
    const st = res?.students?.[0] || { fullyPaid: 0, partly: 0, notPaid: 0 };

    return {
      concessions,
      concessionTotals: { given: this.round(given), added: this.round(added) },
      topDue: due.map((d: any) => {
        const s = stu.get(String(d._id));
        return {
          studentId: String(d._id),
          name: s ? `${s.firstName || ''} ${s.lastName || ''}`.trim() : '—',
          admissionNumber: s?.admissionNumber || '',
          className: [cls.get(String(d.class))?.name, d.section].filter(Boolean).join(' · '),
          due: this.round(d.due), bills: d.bills,
          daysLate: Math.max(0, Math.floor((now.getTime() - new Date(d.oldest).getTime()) / MS_DAY)),
        };
      }),
      studentsByState: { fullyPaid: st.fullyPaid, partly: st.partly, notPaid: st.notPaid },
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
