import { schoolEvents, STUDENT_PLACED, StudentPlacedEvent } from '../../common/utils/school-events';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { FeePeriodType } from '../../database/schemas/fee.schema';
import { BillingCycle, FeeComponentPricingType } from '../../database/schemas/fee-structure.schema';
import { FeesService } from './fees.service';
import { FeeComponentDto } from './dto/fee-structure.dto';
import { BulkCreateFeeStructuresDto, BulkGenerateFeesDto, CopyFeeYearDto } from './dto/fee-setup.dto';
import { SchoolCacheInterceptor } from '../../common/interceptors/school-cache.interceptor';

export interface ClassResult {
  classId: string;
  className: string;
  structureId?: string;
  action: 'created' | 'updated' | 'skipped' | 'failed';
  reason?: string;
  generated?: number;
  generateIssues?: number;
}

/**
 * "One click" fee setup on top of FeesService:
 *  - create the same plan for many / all classes (with optional per-class amounts)
 *  - generate fees for many plans at once
 *  - copy a whole academic year's plans with a % increase
 * All money logic (pricing, due dates, duplicates) stays in FeesService.
 */
@Injectable()
export class FeeSetupService {
  private readonly logger = new Logger(FeeSetupService.name);

  constructor(
    private readonly tenantDb: TenantDatabaseService,
    private readonly fees: FeesService,
  ) {
    // a student joined or moved class: add their bill now (several in a row are handled together)
    const waiting = new Map<string, NodeJS.Timeout>();
    schoolEvents.on(STUDENT_PLACED, (e: StudentPlacedEvent) => {
      if (!e?.schoolCode || String(process.env.FEE_AUTO_BILLING || '').toLowerCase() === 'off') return;
      clearTimeout(waiting.get(e.schoolCode) as any);
      waiting.set(e.schoolCode, setTimeout(() => {
        waiting.delete(e.schoolCode);
        this.autoBillSchool(e.schoolCode).catch(err => this.logger.warn(`[${e.schoolCode}] billing new students failed: ${err?.message}`));
      }, 1500));
    });
  }

  // ───────────────────────── helpers ─────────────────────────
  static currentPeriod(cycle: BillingCycle | string, now = new Date()): number {
    const m = now.getMonth() + 1;
    switch (cycle) {
      case BillingCycle.MONTHLY: return m;
      case BillingCycle.QUARTERLY: return Math.ceil(m / 3);
      case BillingCycle.HALF_YEARLY: return m <= 6 ? 1 : 2;
      default: return 1;
    }
  }

  static periodsPerYear(cycle: BillingCycle | string): number {
    switch (cycle) {
      case BillingCycle.MONTHLY: return 12;
      case BillingCycle.QUARTERLY: return 4;
      case BillingCycle.HALF_YEARLY: return 2;
      default: return 1;
    }
  }

  /**
   * Billing dates inside one academic year, counted from the year's first month
   * (an April–March year bills half-yearly in April and October, yearly once in April).
   */
  static billingPoints(cycle: BillingCycle | string, yearStart: Date, yearEnd: Date): Date[] {
    const n = FeeSetupService.periodsPerYear(cycle);
    const step = 12 / n;
    const points: Date[] = [];
    for (let k = 0; k < n; k++) {
      const d = new Date(yearStart.getFullYear(), yearStart.getMonth() + k * step, 1);
      if (d <= yearEnd) points.push(d);
    }
    return points;
  }

  /** Billing dates that are due by `now`: the latest one, or all of them when includePast. */
  static duePoints(cycle: BillingCycle | string, yearStart: Date, yearEnd: Date, now: Date, includePast = false): Date[] {
    const endOfYear = new Date(yearEnd.getFullYear(), yearEnd.getMonth(), yearEnd.getDate(), 23, 59, 59);
    if (now < new Date(yearStart.getFullYear(), yearStart.getMonth(), 1) || now > endOfYear) return [];
    const due = FeeSetupService.billingPoints(cycle, yearStart, yearEnd).filter(p => p <= now);
    return includePast ? due : due.slice(-1);
  }

  /** Window of an academic year; falls back to the calendar year around `now`. */
  static yearWindow(year: any, now = new Date()): { start: Date; end: Date } | null {
    if (year?.startDate && year?.endDate) return { start: new Date(year.startDate), end: new Date(year.endDate) };
    if (year?.isCurrent) return { start: new Date(now.getFullYear(), 0, 1), end: new Date(now.getFullYear(), 11, 31) };
    return null;
  }

  static applyAmounts(components: FeeComponentDto[], amounts?: Record<string, number>): FeeComponentDto[] {
    return components.map(c => {
      const copy: FeeComponentDto = JSON.parse(JSON.stringify(c));
      const override = amounts?.[c.name];
      if (override !== undefined && override !== null && !isNaN(Number(override)) && copy.pricingType !== FeeComponentPricingType.DISTANCE_TIERED) {
        copy.amount = Math.max(0, Number(override));
      }
      return copy;
    });
  }

  static scale(amount: number, percent: number, roundTo: number): number {
    const raw = (Number(amount) || 0) * (1 + percent / 100);
    const step = roundTo > 0 ? roundTo : 1;
    return Math.max(0, Math.round(raw / step) * step);
  }

  static planName(template: string | undefined, className: string, yearName: string): string {
    const t = (template || '').trim() || '{class} fees {year}';
    const name = t.replace(/\{class\}/gi, className).replace(/\{year\}/gi, yearName).replace(/\s+/g, ' ').trim();
    // A fixed name for several classes still needs to be told apart.
    return /\{class\}/i.test(t) ? name : `${name} · ${className}`;
  }

  private async models(schoolCode: string) {
    const [Structure, Class, Year] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'FeeStructure'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Class'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'AcademicYear'),
    ]);
    return { Structure, Class, Year };
  }

  private async generateFor(structure: any, mode: 'current' | 'all' | 'period', schoolCode: string, userId: string, periodNumber?: number, year?: number) {
    const cycle = structure.billingCycle as BillingCycle;
    const now = new Date();
    const res: any = await this.fees.generateFeesFromStructure(
      {
        feeStructureId: String(structure._id),
        periodType: cycle as unknown as FeePeriodType,
        year: year || now.getFullYear(),
        generateAllPeriods: mode === 'all',
        periodNumber: mode === 'all' ? undefined : (mode === 'period' && periodNumber ? periodNumber : FeeSetupService.currentPeriod(cycle, now)),
      } as any,
      schoolCode,
      userId,
    );
    const created = Number(res?.totalSuccess ?? res?.success ?? 0) || 0;
    const issues = Array.isArray(res?.errors) ? res.errors.filter((e: any) => !/already exists/i.test(e?.error || '')).length : Number(res?.failed || 0) || 0;
    const already = Array.isArray(res?.errors) ? res.errors.filter((e: any) => /already exists/i.test(e?.error || '')).length : 0;
    return { created, issues, already };
  }

  /**
   * Add the due period(s) of one plan to its students. Safe to repeat:
   * students who already have that period's fee are skipped.
   */
  async billPlan(structure: any, year: any, schoolCode: string, userId: string, opts: { includePast?: boolean; now?: Date; quick?: boolean } = {}) {
    const now = opts.now || new Date();
    const win = FeeSetupService.yearWindow(year, now);
    const out = { created: 0, issues: 0, periods: 0 };
    if (!win || structure?.isActive === false) return out;
    const cycle = structure.billingCycle as BillingCycle;
    const dueDay = Math.min(28, Math.max(1, Number(structure.dueDays?.[0]) || 10));

    for (const point of FeeSetupService.duePoints(cycle, win.start, win.end, now, opts.includePast)) {
      const periodNumber = FeeSetupService.currentPeriod(cycle, point);
      const calYear = point.getFullYear();
      if (opts.quick && await this.isFullyBilled(structure, cycle, periodNumber, calYear, schoolCode)) continue;
      try {
        const res: any = await this.fees.generateFeesFromStructure({
          feeStructureId: String(structure._id),
          periodType: cycle as unknown as FeePeriodType,
          periodNumber,
          year: calYear,
          generateAllPeriods: false,
          dueDate: new Date(Date.UTC(point.getFullYear(), point.getMonth(), dueDay, 12)),
        } as any, schoolCode, userId);
        out.periods++;
        out.created += Number(res?.totalSuccess ?? 0) || 0;
        out.issues += Array.isArray(res?.errors) ? res.errors.filter((e: any) => !/already exists/i.test(e?.error || '')).length : 0;
      } catch (e: any) {
        // An empty class is not an error: its students are billed once they join.
        if (!/no students/i.test(e?.message || '')) throw e;
      }
    }
    return out;
  }

  /** Cheap check so the hourly run does not touch classes that are already billed. */
  private async isFullyBilled(structure: any, cycle: string, periodNumber: number, year: number, schoolCode: string): Promise<boolean> {
    const [Student, Fee] = await Promise.all([
      this.tenantDb.getTenantModel<any>(schoolCode, 'Student'),
      this.tenantDb.getTenantModel<any>(schoolCode, 'Fee'),
    ]);
    const students = await Student.countDocuments(FeesService.billableStudentFilter(structure.class, structure.section));
    if (!students) return true;
    const feeFilter: any = { class: structure.class, periodType: cycle, periodNumber, year };
    if (structure.section) feeFilter.section = structure.section;
    const fees = await Fee.countDocuments(feeFilter);
    return fees >= students;
  }

  /** Hourly job: bill every active plan of the running academic year(s) of one school. */
  async autoBillSchool(schoolCode: string, now = new Date()) {
    try {
      return await this.autoBillSchoolNow(schoolCode, now);
    } finally {
      // new bills or late marks: shared totals start over (in every server process)
      await SchoolCacheInterceptor.clear(schoolCode, (await this.models(schoolCode).catch(() => null as any))?.Structure?.db);
    }
  }

  private async autoBillSchoolNow(schoolCode: string, now: Date) {
    try { await this.fees.markOverdue?.(schoolCode, true); } catch { /* not critical */ }
    const { Structure, Year } = await this.models(schoolCode);
    const years = await Year.find({
      $or: [
        { startDate: { $lte: now }, endDate: { $gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) } },
        { isCurrent: true, startDate: { $exists: false } },
      ],
    }).lean();
    let created = 0, issues = 0;
    for (const year of years as any[]) {
      const plans = await Structure.find({ academicYear: year._id, isActive: true }).lean();
      for (const plan of plans as any[]) {
        try {
          const r = await this.billPlan(plan, year, schoolCode, 'system', { now, quick: true });
          created += r.created; issues += r.issues;
        } catch (e: any) {
          this.logger.warn(`[${schoolCode}] auto-billing "${plan.name}" failed: ${e?.message}`);
        }
      }
    }
    if (created) this.logger.log(`[${schoolCode}] auto-billing added ${created} fee(s)`);
    return { created, issues };
  }

  // ───────────────────────── bulk create ─────────────────────────
  async bulkCreate(dto: BulkCreateFeeStructuresDto, schoolCode: string, userId: string) {
    const { Structure, Class, Year } = await this.models(schoolCode);

    const year: any = await Year.findById(dto.academicYear).select('name startDate endDate isCurrent').lean();
    if (!year) throw new NotFoundException('Academic year not found');

    const classFilter: any = dto.allClasses
      ? { isActive: { $ne: false } }
      : { _id: { $in: (dto.classIds || []).map(id => new Types.ObjectId(id)) } };
    const classes = await Class.find(classFilter).select('name grade').sort({ grade: 1, name: 1 }).lean();
    if (!classes.length) throw new BadRequestException('Choose at least one class');

    const existing = await Structure.find({
      academicYear: new Types.ObjectId(dto.academicYear),
      class: { $in: classes.map((c: any) => c._id) },
      isActive: true,
      $or: [{ section: null }, { section: '' }, { section: { $exists: false } }],
    }).select('_id class').lean();
    const existingByClass = new Map(existing.map((s: any) => [String(s.class), s]));
    const overrides = new Map((dto.classOverrides || []).map(o => [o.classId, o.amounts]));
    const ifExists = dto.ifExists || 'skip';
    const generate = dto.generate || 'auto';

    const results: ClassResult[] = [];
    for (const cls of classes as any[]) {
      const classId = String(cls._id);
      const className = cls.name || `Grade ${cls.grade}`;
      const components = FeeSetupService.applyAmounts(dto.components, overrides.get(classId));
      const name = FeeSetupService.planName(dto.name, className, year.name);
      const prior: any = existingByClass.get(classId);
      try {
        let structure: any;
        if (prior && ifExists === 'skip') {
          results.push({ classId, className, structureId: String(prior._id), action: 'skipped', reason: 'Already has a fee plan for this year' });
          continue;
        } else if (prior) {
          structure = await this.fees.updateFeeStructure(String(prior._id), {
            name, billingCycle: dto.billingCycle, components, dueDays: [dto.dueDay || 10],
            lateFeePenalty: dto.lateFeePenalty ?? 0, gracePeriodDays: dto.gracePeriodDays ?? 5, description: dto.description,
            lateFeeType: dto.lateFeeType || 'percent', lateFeeRepeat: dto.lateFeeRepeat || 'once', lateFeeMax: dto.lateFeeMax || 0,
          } as any, schoolCode);
          results.push({ classId, className, structureId: String(structure._id), action: 'updated' });
        } else {
          structure = await this.fees.createFeeStructure({
            academicYear: dto.academicYear, class: classId, name, billingCycle: dto.billingCycle, components,
            dueDays: [dto.dueDay || 10], lateFeePenalty: dto.lateFeePenalty ?? 0, gracePeriodDays: dto.gracePeriodDays ?? 5,
            lateFeeType: dto.lateFeeType || 'percent', lateFeeRepeat: dto.lateFeeRepeat || 'once', lateFeeMax: dto.lateFeeMax || 0,
            description: dto.description,
          } as any, schoolCode, userId);
          results.push({ classId, className, structureId: String(structure._id), action: 'created' });
        }

        if (generate !== 'none') {
          const last = results[results.length - 1];
          try {
            const g = generate === 'auto'
              ? await this.billPlan(structure, year, schoolCode, userId, { includePast: !!dto.billPast })
              : await this.generateFor(structure, generate, schoolCode, userId).then(r => ({ created: r.created, issues: r.issues }));
            last.generated = g.created;
            last.generateIssues = g.issues;
          } catch (e: any) {
            last.generated = 0;
            last.reason = e?.message || 'Could not add fees';
          }
        }
      } catch (e: any) {
        results.push({ classId, className, action: 'failed', reason: e?.message || 'Could not save' });
      }
    }

    const count = (a: ClassResult['action']) => results.filter(r => r.action === a).length;
    this.logger.log(`Bulk fee plan: ${count('created')} created, ${count('updated')} updated, ${count('skipped')} skipped`);
    return {
      created: count('created'),
      updated: count('updated'),
      skipped: count('skipped'),
      failed: count('failed'),
      feesGenerated: results.reduce((t, r) => t + (r.generated || 0), 0),
      results,
    };
  }

  // ───────────────────────── bulk generate ─────────────────────────
  async bulkGenerate(dto: BulkGenerateFeesDto, schoolCode: string, userId: string) {
    const { Structure } = await this.models(schoolCode);
    const filter: any = { isActive: true };
    if (dto.structureIds?.length) filter._id = { $in: dto.structureIds.map(id => new Types.ObjectId(id)) };
    else if (dto.academicYear) filter.academicYear = new Types.ObjectId(dto.academicYear);
    else throw new BadRequestException('Choose fee plans or an academic year');
    if (dto.mode === 'period' && !dto.periodNumber) throw new BadRequestException('Choose which period to generate');

    const structures = await Structure.find(filter).populate('class', 'name grade').sort({ createdAt: 1 }).lean();
    if (!structures.length) throw new BadRequestException('No active fee plans found');

    const results: any[] = [];
    let created = 0, already = 0, issues = 0;
    for (const s of structures as any[]) {
      const className = s.class?.name || 'Class';
      try {
        const g = await this.generateFor(s, dto.mode, schoolCode, userId, dto.periodNumber, dto.year);
        created += g.created; already += g.already; issues += g.issues;
        results.push({ structureId: String(s._id), name: s.name, className, generated: g.created, alreadyExisted: g.already, issues: g.issues });
      } catch (e: any) {
        results.push({ structureId: String(s._id), name: s.name, className, generated: 0, error: e?.message || 'Failed' });
      }
    }
    return { plans: structures.length, created, alreadyExisted: already, issues, results };
  }

  // ───────────────────────── copy year ─────────────────────────
  async copyYear(dto: CopyFeeYearDto, schoolCode: string, userId: string) {
    if (dto.fromAcademicYear === dto.toAcademicYear) throw new BadRequestException('Choose two different academic years');
    const { Structure, Year } = await this.models(schoolCode);
    const [from, to]: any[] = await Promise.all([
      Year.findById(dto.fromAcademicYear).select('name').lean(),
      Year.findById(dto.toAcademicYear).select('name').lean(),
    ]);
    if (!from || !to) throw new NotFoundException('Academic year not found');

    const source = await Structure.find({ academicYear: new Types.ObjectId(dto.fromAcademicYear), isActive: true }).lean();
    if (!source.length) throw new BadRequestException(`No active fee plans in ${from.name}`);

    const target = await Structure.find({ academicYear: new Types.ObjectId(dto.toAcademicYear), isActive: true }).select('_id class section').lean();
    const key = (s: any) => `${String(s.class)}|${s.section || ''}`;
    const targetByKey = new Map(target.map((s: any) => [key(s), s]));
    const pct = Number(dto.increasePercent) || 0;
    const roundTo = Number(dto.roundTo) || 1;
    const ifExists = dto.ifExists || 'skip';

    let created = 0, updated = 0, skipped = 0;
    const failed: any[] = [];
    for (const s of source as any[]) {
      const components: FeeComponentDto[] = (s.components || []).map((c: any) => ({
        name: c.name,
        amount: c.amount !== undefined ? FeeSetupService.scale(c.amount, pct, roundTo) : undefined,
        isOptional: !!c.isOptional,
        description: c.description,
        pricingType: c.pricingType,
        appliesTo: c.appliesTo,
        distanceTiers: Array.isArray(c.distanceTiers)
          ? c.distanceTiers.map((t: any) => ({ maxDistanceKm: t.maxDistanceKm ?? null, amount: FeeSetupService.scale(t.amount, pct, roundTo) }))
          : undefined,
      }));
      const name = String(s.name || '').includes(from.name) ? String(s.name).split(from.name).join(to.name) : `${s.name} (${to.name})`;
      const prior: any = targetByKey.get(key(s));
      try {
        if (prior && ifExists === 'skip') { skipped++; continue; }
        const base = {
          name, billingCycle: s.billingCycle, splitOption: s.splitOption, components, dueDays: s.dueDays?.length ? s.dueDays : [10],
          lateFeePenalty: s.lateFeePenalty || 0, gracePeriodDays: s.gracePeriodDays ?? 5, description: s.description,
          lateFeeType: s.lateFeeType || 'percent', lateFeeRepeat: s.lateFeeRepeat || 'once', lateFeeMax: s.lateFeeMax || 0,
        };
        if (prior) {
          await this.fees.updateFeeStructure(String(prior._id), base as any, schoolCode);
          updated++;
        } else {
          await this.fees.createFeeStructure({ ...base, academicYear: dto.toAcademicYear, class: String(s.class), section: s.section || undefined } as any, schoolCode, userId);
          created++;
        }
      } catch (e: any) {
        failed.push({ name: s.name, reason: e?.message || 'Failed' });
      }
    }
    return { from: from.name, to: to.name, created, updated, skipped, failed: failed.length, errors: failed };
  }
}
