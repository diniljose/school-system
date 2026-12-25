import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';
import { Model, Types } from 'mongoose';
import { School, SchoolDocument, SchoolStatus } from '../../database/schemas/school.schema';
import { TenantDatabaseService } from '../../database/tenant-database.service';
import { ALL_MODULE_KEYS, CORE_KEY, DEFAULT_PLANS, DEFAULT_SETTINGS, MODULE_CATALOG, ModuleDef } from './platform.catalog';
import { runsScheduledJobs } from '../../common/utils/scheduled-jobs';

export type Cycle = 'monthly' | 'yearly';
export type PlanStatus = 'pending' | 'trial' | 'trial_ended' | 'active' | 'past_due' | 'suspended' | 'cancelled';

/** What a school is on: stored on the School document as `plan`. */
export interface SchoolPlan {
  planKey: string | null;      // null = custom pick of modules
  planName: string;
  modules: string[];
  billingCycle: Cycle;
  priceOverride?: number | null;   // per cycle, before discount/tax
  discountPercent?: number;
  status: PlanStatus;
  trialDays?: number;
  trialEndsAt?: Date | null;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  notes?: string;
  requested?: { planKey: string | null; modules: string[]; billingCycle: Cycle };
}

const round = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const addCycle = (d: Date, c: Cycle) => { const x = new Date(d); c === 'yearly' ? x.setFullYear(x.getFullYear() + 1) : x.setMonth(x.getMonth() + 1); return x; };
const addDays = (d: Date, n: number) => new Date(new Date(d).getTime() + n * 86_400_000);
const isObj = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base: any, patch: any): any {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? base : patch;
  const out: any = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  return out;
}

/**
 * The software owner's control room for the school product:
 * modules & prices, plans, trial rules, what each school is on, invoices and billing.
 */
@Injectable()
export class PlatformService implements OnModuleInit {
  private readonly logger = new Logger(PlatformService.name);
  private moduleCache = new Map<string, { at: number; keys: Set<string> }>();
  private billingBusy = false;

  constructor(
    @InjectModel('PlatformSettings') private settingsModel: Model<any>,
    @InjectModel('PlatformModule') private moduleModel: Model<any>,
    @InjectModel('PlatformPlan') private planModel: Model<any>,
    @InjectModel('PlatformInvoice') private invoiceModel: Model<any>,
    @InjectModel(School.name) private schoolModel: Model<SchoolDocument>,
    private readonly tenantDb: TenantDatabaseService,
  ) {}

  /** First start: put the default modules / plans / settings in place (never overwrites edits). */
  async onModuleInit(): Promise<void> {
    try {
      for (const [i, m] of MODULE_CATALOG.entries()) {
        await this.moduleModel.updateOne(
          { key: m.key },
          { $setOnInsert: { key: m.key, name: m.name, description: m.description, icon: m.icon, category: m.category, core: !!m.core, price: m.defaultPrice, priceType: 'flat', highlights: m.highlights, isActive: true, sort: i } },
          { upsert: true },
        );
      }
      if (!(await this.planModel.estimatedDocumentCount())) await this.planModel.insertMany(DEFAULT_PLANS.map(p => ({ ...p, isActive: true })));
      await this.settingsModel.updateOne({ key: 'main' }, { $setOnInsert: { key: 'main', data: {} } }, { upsert: true });
    } catch (e: any) {
      this.logger.warn(`Could not seed platform defaults: ${e?.message}`);
    }
  }

  // ───────────────────────── settings ─────────────────────────

  async getSettings(): Promise<typeof DEFAULT_SETTINGS> {
    const doc: any = await this.settingsModel.findOne({ key: 'main' }).lean();
    const merged = deepMerge(DEFAULT_SETTINGS, doc?.data || {});
    // products: keep defaults that were never saved
    const saved = (doc?.data?.products || []) as any[];
    merged.products = DEFAULT_SETTINGS.products.map(p => ({ ...p, ...(saved.find(s => s.key === p.key) || {}) }));
    return merged;
  }

  async updateSettings(patch: any) {
    const allowed = ['brandName', 'tagline', 'currency', 'trialDays', 'trialAllModules', 'billAfterTrial', 'autoApprove', 'yearlyDiscountPercent', 'taxPercent', 'taxLabel', 'invoiceDueDays', 'graceDays', 'autoSuspend', 'home', 'products', 'tuition'];
    const clean: any = {};
    for (const k of allowed) if (patch?.[k] !== undefined) clean[k] = patch[k];
    const nums: Record<string, [number, number]> = { trialDays: [0, 365], yearlyDiscountPercent: [0, 90], taxPercent: [0, 50], invoiceDueDays: [0, 90], graceDays: [0, 180] };
    for (const [k, [lo, hi]] of Object.entries(nums)) {
      if (clean[k] !== undefined) {
        const n = Number(clean[k]);
        if (!Number.isFinite(n) || n < lo || n > hi) throw new BadRequestException(`${k} must be between ${lo} and ${hi}`);
        clean[k] = n;
      }
    }
    if (clean.currency !== undefined && !/^[A-Z]{3}$/.test(String(clean.currency))) throw new BadRequestException('Currency must be a 3-letter code like USD');
    if (clean.home?.faq && !Array.isArray(clean.home.faq)) throw new BadRequestException('FAQ must be a list');
    if (clean.home?.faq) clean.home.faq = clean.home.faq.filter((f: any) => f?.q?.trim() && f?.a?.trim()).slice(0, 30).map((f: any) => ({ q: String(f.q).slice(0, 200), a: String(f.a).slice(0, 2000) }));
    if (clean.products) {
      if (!Array.isArray(clean.products)) throw new BadRequestException('products must be a list');
      clean.products = clean.products.filter((p: any) => DEFAULT_SETTINGS.products.some(d => d.key === p?.key))
        .map((p: any) => ({ key: p.key, name: String(p.name || '').slice(0, 60), tagline: String(p.tagline || '').slice(0, 160), enabled: p.enabled !== false }));
    }
    if (clean.tuition?.commissionPercent !== undefined) {
      const c = Number(clean.tuition.commissionPercent);
      if (!Number.isFinite(c) || c < 0 || c > 50) throw new BadRequestException('Commission must be 0–50%');
    }
    const doc: any = await this.settingsModel.findOne({ key: 'main' }).lean();
    const data = deepMerge(doc?.data || {}, clean);
    if (clean.products) data.products = clean.products;
    if (clean.home?.faq) data.home.faq = clean.home.faq;
    await this.settingsModel.updateOne({ key: 'main' }, { $set: { data } }, { upsert: true });
    this.forget();
    return this.getSettings();
  }

  // ───────────────────────── modules & plans ─────────────────────────

  async listModules(onlyActive = false) {
    const rows = await this.moduleModel.find(onlyActive ? { isActive: true } : {}).sort({ sort: 1 }).lean();
    return rows.map((r: any) => ({ ...r, routes: MODULE_CATALOG.find(m => m.key === r.key)?.routes || [] }));
  }

  async updateModule(key: string, dto: any) {
    const def = MODULE_CATALOG.find(m => m.key === key);
    if (!def) throw new NotFoundException('Unknown module');
    const set: any = {};
    for (const k of ['name', 'description', 'icon']) if (typeof dto[k] === 'string' && dto[k].trim()) set[k] = dto[k].trim().slice(0, k === 'description' ? 400 : 60);
    if (dto.price !== undefined) {
      const p = Number(dto.price);
      if (!Number.isFinite(p) || p < 0) throw new BadRequestException('Price must be 0 or more');
      set.price = round(p);
    }
    if (dto.priceType !== undefined) {
      if (!['flat', 'per_student'].includes(dto.priceType)) throw new BadRequestException('priceType must be flat or per_student');
      set.priceType = dto.priceType;
    }
    if (Array.isArray(dto.highlights)) set.highlights = dto.highlights.map((h: any) => String(h).trim().slice(0, 60)).filter(Boolean).slice(0, 6);
    if (dto.isActive !== undefined) {
      if (def.core && dto.isActive === false) throw new BadRequestException('School essentials is always included and cannot be hidden.');
      set.isActive = !!dto.isActive;
    }
    if (dto.sort !== undefined) set.sort = Number(dto.sort) || 0;
    const r = await this.moduleModel.findOneAndUpdate({ key }, { $set: set }, { new: true }).lean();
    this.forget();
    return r;
  }

  async listPlans(onlyActive = false) {
    return this.planModel.find(onlyActive ? { isActive: true } : {}).sort({ sort: 1, monthlyPrice: 1 }).lean();
  }

  private cleanPlan(dto: any, partial: boolean) {
    const out: any = {};
    if (!partial || dto.name !== undefined) {
      if (!String(dto.name || '').trim()) throw new BadRequestException('Plan name is required');
      out.name = String(dto.name).trim().slice(0, 40);
    }
    for (const k of ['tagline', 'description']) if (dto[k] !== undefined) out[k] = String(dto[k] || '').slice(0, k === 'tagline' ? 120 : 600);
    if (!partial || dto.modules !== undefined) {
      const mods = Array.isArray(dto.modules) ? dto.modules.filter((m: string) => ALL_MODULE_KEYS.includes(m)) : [];
      out.modules = [...new Set([CORE_KEY, ...mods])];
    }
    for (const k of ['monthlyPrice', 'yearlyPrice', 'maxStudents', 'sort']) {
      if (dto[k] !== undefined) {
        const n = Number(dto[k]);
        if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${k} must be 0 or more`);
        out[k] = k === 'maxStudents' || k === 'sort' ? Math.floor(n) : round(n);
      }
    }
    for (const k of ['highlight', 'isActive']) if (dto[k] !== undefined) out[k] = !!dto[k];
    return out;
  }

  async createPlan(dto: any) {
    const data = this.cleanPlan(dto, false);
    let key = String(dto.key || data.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'plan';
    while (await this.planModel.exists({ key })) key = `${key}-${Math.random().toString(36).slice(2, 5)}`;
    if (data.yearlyPrice === undefined && data.monthlyPrice !== undefined) {
      const s = await this.getSettings();
      data.yearlyPrice = round(data.monthlyPrice * 12 * (1 - s.yearlyDiscountPercent / 100));
    }
    return (await this.planModel.create({ ...data, key, isActive: data.isActive ?? true })).toObject();
  }

  async updatePlan(key: string, dto: any) {
    const r = await this.planModel.findOneAndUpdate({ key }, { $set: this.cleanPlan(dto, true) }, { new: true }).lean();
    if (!r) throw new NotFoundException('Plan not found');
    return r;
  }

  async deletePlan(key: string) {
    const inUse = await this.schoolModel.countDocuments({ 'plan.planKey': key, status: { $ne: SchoolStatus.REJECTED } });
    if (inUse) {
      await this.planModel.updateOne({ key }, { $set: { isActive: false } });
      return { hidden: true, message: `${inUse} school(s) use this plan, so it was hidden from new sign-ups instead of deleted.` };
    }
    const r = await this.planModel.deleteOne({ key });
    if (!r.deletedCount) throw new NotFoundException('Plan not found');
    return { deleted: true };
  }

  // ───────────────────────── pricing ─────────────────────────

  /** Price of a school's plan for one billing cycle, with every line explained. */
  async quote(input: { planKey?: string | null; modules?: string[]; billingCycle?: Cycle; priceOverride?: number | null; discountPercent?: number; students?: number }) {
    const s = await this.getSettings();
    const cycle: Cycle = input.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    const students = Math.max(0, Number(input.students) || 0);
    const lines: { label: string; amount: number }[] = [];
    let modules: string[];
    let planName = 'Custom';
    const plan: any = input.planKey ? await this.planModel.findOne({ key: input.planKey }).lean() : null;
    if (input.planKey && !plan) throw new BadRequestException('Unknown plan');
    if (plan) {
      modules = plan.modules;
      planName = plan.name;
      lines.push({ label: `${plan.name} plan (${cycle})`, amount: cycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice });
    } else {
      modules = [...new Set([CORE_KEY, ...(input.modules || []).filter(m => ALL_MODULE_KEYS.includes(m))])];
      const defs = await this.moduleModel.find({ key: { $in: modules } }).sort({ sort: 1 }).lean();
      let monthly = 0;
      for (const m of defs as any[]) {
        const amt = m.priceType === 'per_student' ? round(m.price * students) : m.price;
        monthly += amt;
        lines.push({ label: m.priceType === 'per_student' ? `${m.name} (${students} students × ${m.price})` : m.name, amount: round(cycle === 'yearly' ? amt * 12 : amt) });
      }
      if (cycle === 'yearly' && s.yearlyDiscountPercent > 0) lines.push({ label: `Yearly saving (${s.yearlyDiscountPercent}%)`, amount: -round(monthly * 12 * s.yearlyDiscountPercent / 100) });
    }
    let subtotal = round(lines.reduce((t, l) => t + l.amount, 0));
    if (input.priceOverride !== undefined && input.priceOverride !== null && Number.isFinite(Number(input.priceOverride))) {
      lines.splice(0, lines.length, { label: `${planName} (special price, ${cycle})`, amount: round(Number(input.priceOverride)) });
      subtotal = round(Number(input.priceOverride));
    }
    const discountPercent = Math.min(100, Math.max(0, Number(input.discountPercent) || 0));
    const discount = round(subtotal * discountPercent / 100);
    const tax = round((subtotal - discount) * (s.taxPercent || 0) / 100);
    return { planName, modules, billingCycle: cycle, currency: s.currency, lines, subtotal, discountPercent, discount, taxPercent: s.taxPercent, taxLabel: s.taxLabel, tax, total: round(subtotal - discount + tax) };
  }

  /** The plan a new school asked for at sign-up (starts as "pending" until approved). */
  async buildRequestedPlan(req: { planKey?: string | null; modules?: string[]; billingCycle?: Cycle }): Promise<SchoolPlan> {
    const s = await this.getSettings();
    const cycle: Cycle = req.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    let planKey: string | null = null, planName = 'Custom', modules: string[];
    if (req.planKey) {
      const p: any = await this.planModel.findOne({ key: req.planKey, isActive: true }).lean();
      if (!p) throw new BadRequestException('That plan is not available. Please choose another.');
      planKey = p.key; planName = p.name; modules = p.modules;
    } else if (req.modules?.length) {
      const active = new Set((await this.moduleModel.find({ isActive: true }).select('key').lean()).map((m: any) => m.key));
      modules = [...new Set([CORE_KEY, ...req.modules.filter(m => active.has(m))])];
    } else {
      // nothing picked: the recommended plan (or everything if there are no plans)
      const p: any = (await this.planModel.findOne({ isActive: true, highlight: true }).lean()) || (await this.planModel.findOne({ isActive: true }).sort({ sort: -1 }).lean());
      if (p) { planKey = p.key; planName = p.name; modules = p.modules; }
      else modules = ALL_MODULE_KEYS;
    }
    return { planKey, planName, modules, billingCycle: cycle, status: 'pending', trialDays: s.trialDays, discountPercent: 0, priceOverride: null, requested: { planKey, modules, billingCycle: cycle } };
  }

  // ───────────────────────── school plans ─────────────────────────

  private async studentCount(code?: string): Promise<number> {
    if (!code) return 0;
    try {
      const Student = await this.tenantDb.getTenantModel<any>(code, 'Student');
      return await Student.countDocuments({ status: { $in: ['active', 'transferred_in'] } });
    } catch { return 0; }
  }

  async schoolPlanView(school: any) {
    const plan: SchoolPlan | undefined = school.plan;
    const s = await this.getSettings();
    const students = await this.studentCount(school.status === SchoolStatus.ACTIVE ? school.code : undefined);
    if (!plan) {
      return { legacy: true, planName: 'All modules (no plan set)', modules: ALL_MODULE_KEYS, enabledModules: ALL_MODULE_KEYS, status: 'active', students };
    }
    const q = await this.quote({ ...plan, students }).catch(() => null);
    const trialLeft = plan.status === 'trial' && plan.trialEndsAt ? Math.max(0, Math.ceil((new Date(plan.trialEndsAt).getTime() - Date.now()) / 86_400_000)) : null;
    const openInvoices = await this.invoiceModel.countDocuments({ school: school._id, status: 'due' });
    return { ...plan, students, quote: q, trialDaysLeft: trialLeft, enabledModules: this.enabledFor(plan, s), openInvoices };
  }

  private enabledFor(plan: SchoolPlan | undefined, s: typeof DEFAULT_SETTINGS): string[] {
    if (!plan) return ALL_MODULE_KEYS;
    if (plan.status === 'trial' && s.trialAllModules) return ALL_MODULE_KEYS;
    if (plan.status === 'trial_ended') return [CORE_KEY]; // data stays visible, extra features wait for the owner's decision
    return [...new Set([CORE_KEY, ...(plan.modules || [])])];
  }

  /** Which modules a school can use right now (cached for 30 s). */
  async enabledModules(schoolCode: string): Promise<Set<string>> {
    const hit = this.moduleCache.get(schoolCode);
    if (hit && Date.now() - hit.at < 30_000) return hit.keys;
    const school: any = await this.schoolModel.findOne({ code: schoolCode }).select('plan status code').lean();
    let keys: Set<string>;
    if (!school) keys = new Set(ALL_MODULE_KEYS);
    else {
      if (school.plan?.status === 'pending' && school.status === SchoolStatus.ACTIVE) await this.startPlan(school._id);
      const fresh: any = school.plan?.status === 'pending' ? await this.schoolModel.findById(school._id).select('plan').lean() : school;
      keys = new Set(this.enabledFor(fresh?.plan, await this.getSettings()));
    }
    this.moduleCache.set(schoolCode, { at: Date.now(), keys });
    return keys;
  }

  private forget(code?: string) { if (code) this.moduleCache.delete(code); else this.moduleCache.clear(); }

  /** Called when a school is approved: the trial starts now (or billing, if there is no trial). */
  @OnEvent('school.approved')
  async onApproved(payload: { schoolId: string }) {
    try { await this.startPlan(payload.schoolId); } catch (e: any) { this.logger.warn(`start plan: ${e?.message}`); }
  }

  async startPlan(schoolId: any) {
    const school: any = await this.schoolModel.findById(schoolId);
    if (!school) return;
    const s = await this.getSettings();
    const plan: SchoolPlan = school.plan || { ...(await this.buildRequestedPlan({ planKey: 'growth' }).catch(() => this.buildRequestedPlan({ modules: ALL_MODULE_KEYS }))) };
    if (plan.status && plan.status !== 'pending') return;
    const now = new Date();
    const days = plan.trialDays ?? s.trialDays;
    if (days > 0) {
      plan.status = 'trial';
      plan.trialEndsAt = addDays(now, days);
      plan.currentPeriodStart = now;
      plan.currentPeriodEnd = plan.trialEndsAt;
    } else {
      plan.status = 'active';
      plan.currentPeriodStart = now;
      plan.currentPeriodEnd = addCycle(now, plan.billingCycle);
    }
    // claim it atomically so two callers never start (and bill) the same school twice
    const r = await this.schoolModel.updateOne(
      { _id: school._id, $or: [{ 'plan.status': 'pending' }, { plan: { $exists: false } }, { plan: null }] },
      { $set: { plan } },
    );
    if (!r.modifiedCount) return;
    school.plan = plan;
    this.forget(school.code);
    if (plan.status === 'active') await this.issueInvoice(school, now, plan.currentPeriodEnd as Date);
  }

  /** Approve a waiting school, with the plan the admin decided on. */
  async approveWithPlan(schoolId: string, adminId: string, body: any, approve: (id: string, by: string, currency?: string) => Promise<any>) {
    const school: any = await this.schoolModel.findById(schoolId).select('status plan').lean();
    if (!school) throw new NotFoundException('School not found');
    if (school.status !== SchoolStatus.PENDING_APPROVAL) throw new BadRequestException('This school is not waiting for approval.');
    const edits: any = {};
    for (const k of ['planKey', 'modules', 'billingCycle', 'trialDays', 'discountPercent', 'priceOverride', 'notes']) if (body?.[k] !== undefined) edits[k] = body[k];
    if (Object.keys(edits).length || !school.plan) await this.updateSchoolPlan(schoolId, edits);
    await approve(schoolId, adminId, body?.currency);
    await this.startPlan(schoolId);
    return this.school(schoolId);
  }

  async updateSchoolPlan(schoolId: string, dto: any) {
    const school: any = await this.schoolModel.findById(schoolId);
    if (!school) throw new NotFoundException('School not found');
    const s = await this.getSettings();
    const plan: SchoolPlan = school.plan ? { ...school.plan } : await this.buildRequestedPlan({ modules: ALL_MODULE_KEYS });
    if (!school.plan && school.status === SchoolStatus.ACTIVE) {
      plan.status = 'active'; plan.currentPeriodStart = new Date(); plan.currentPeriodEnd = addCycle(new Date(), plan.billingCycle);
    }
    if (dto.planKey !== undefined) {
      if (dto.planKey) {
        const p: any = await this.planModel.findOne({ key: dto.planKey }).lean();
        if (!p) throw new BadRequestException('Unknown plan');
        plan.planKey = p.key; plan.planName = p.name; plan.modules = p.modules;
      } else { plan.planKey = null; plan.planName = 'Custom'; }
    }
    if (dto.modules !== undefined) {
      if (!Array.isArray(dto.modules)) throw new BadRequestException('modules must be a list');
      plan.modules = [...new Set([CORE_KEY, ...dto.modules.filter((m: string) => ALL_MODULE_KEYS.includes(m))])];
      if (plan.planKey) {
        const p: any = await this.planModel.findOne({ key: plan.planKey }).lean();
        const same = p && p.modules.length === plan.modules.length && p.modules.every((m: string) => plan.modules.includes(m));
        if (!same) { plan.planKey = null; plan.planName = 'Custom'; }
      }
    }
    if (dto.billingCycle !== undefined) {
      if (!['monthly', 'yearly'].includes(dto.billingCycle)) throw new BadRequestException('billingCycle must be monthly or yearly');
      plan.billingCycle = dto.billingCycle;
    }
    if (dto.priceOverride !== undefined) {
      if (dto.priceOverride === null || dto.priceOverride === '') plan.priceOverride = null;
      else {
        const n = Number(dto.priceOverride);
        if (!Number.isFinite(n) || n < 0) throw new BadRequestException('Special price must be 0 or more');
        plan.priceOverride = round(n);
      }
    }
    if (dto.discountPercent !== undefined) {
      const n = Number(dto.discountPercent);
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new BadRequestException('Discount must be 0–100%');
      plan.discountPercent = n;
    }
    if (dto.trialDays !== undefined) {
      const n = Number(dto.trialDays);
      if (!Number.isFinite(n) || n < 0 || n > 365) throw new BadRequestException('Trial days must be 0–365');
      plan.trialDays = n;
      if (plan.status === 'trial' && plan.currentPeriodStart) {
        plan.trialEndsAt = addDays(new Date(plan.currentPeriodStart), n);
        plan.currentPeriodEnd = plan.trialEndsAt;
      }
    }
    if (dto.extendTrialDays !== undefined) {
      const n = Number(dto.extendTrialDays);
      if (!Number.isFinite(n) || n < 1 || n > 365) throw new BadRequestException('Extend by 1–365 days');
      const base = plan.status === 'trial' && plan.trialEndsAt && new Date(plan.trialEndsAt) > new Date() ? new Date(plan.trialEndsAt) : new Date();
      plan.status = 'trial';
      plan.trialEndsAt = addDays(base, n);
      plan.currentPeriodEnd = plan.trialEndsAt;
      plan.currentPeriodStart = plan.currentPeriodStart || new Date();
    }
    let startBilling = false;
    if (dto.status !== undefined) {
      if (!['trial', 'trial_ended', 'active', 'past_due', 'suspended', 'cancelled'].includes(dto.status)) throw new BadRequestException('Unknown status');
      // moving a trial school to "Active (paying)" starts its first paid period today
      if (dto.status === 'active' && ['trial', 'trial_ended', 'pending'].includes(plan.status)) {
        plan.currentPeriodStart = new Date();
        plan.currentPeriodEnd = addCycle(plan.currentPeriodStart, plan.billingCycle);
        startBilling = school.status === SchoolStatus.ACTIVE;
      }
      if (dto.status === 'trial' && plan.status !== 'trial' && dto.extendTrialDays === undefined) {
        // back to a trial without a day count: give a fresh standard trial from today
        plan.trialEndsAt = addDays(new Date(), plan.trialDays || s.trialDays || 14);
        plan.currentPeriodStart = new Date(); plan.currentPeriodEnd = plan.trialEndsAt;
      }
      plan.status = dto.status;
    }
    if (dto.notes !== undefined) plan.notes = String(dto.notes || '').slice(0, 1000);
    school.plan = plan;
    school.markModified('plan');
    await school.save();
    this.forget(school.code);
    void s;
    if (startBilling) await this.issueInvoice(school, plan.currentPeriodStart as Date, plan.currentPeriodEnd as Date);
    return this.schoolPlanView(school.toObject());
  }

  // ───────────────────────── invoices & billing ─────────────────────────

  private async nextNumber(): Promise<string> {
    const y = new Date().getFullYear();
    const last: any = await this.invoiceModel.findOne({ number: new RegExp(`^INV-${y}-`) }).sort({ number: -1 }).select('number').lean();
    const n = last ? Number(String(last.number).split('-')[2]) + 1 : 1;
    return `INV-${y}-${String(n).padStart(4, '0')}`;
  }

  private async issueInvoice(school: any, start: Date, end: Date) {
    const plan: SchoolPlan = school.plan;
    const s = await this.getSettings();
    const q = await this.quote({ ...plan, students: await this.studentCount(school.code) });
    if (q.total <= 0) return null;
    for (let i = 0; i < 3; i++) {
      try {
        return (await this.invoiceModel.create({
          number: await this.nextNumber(), school: school._id, schoolName: school.name, schoolCode: school.code,
          periodStart: start, periodEnd: end, lines: q.lines, subtotal: q.subtotal, discount: q.discount, tax: q.tax, total: q.total,
          currency: q.currency, status: 'due', dueDate: addDays(start, s.invoiceDueDays),
          notes: `${q.planName} · ${plan.billingCycle}`,
        })).toObject();
      } catch (e: any) { if (e?.code !== 11000) throw e; }
    }
    throw new BadRequestException('Could not number the invoice, please retry');
  }

  /** Bill one school for its current period now (if it isn't billed already). */
  async billSchoolNow(schoolId: string) {
    const school: any = await this.schoolModel.findById(schoolId);
    if (!school) throw new NotFoundException('School not found');
    if (!school.plan) throw new BadRequestException('Set a plan for this school first.');
    if (school.plan.status === 'trial') throw new BadRequestException('This school is still on its free trial. End the trial (set status to Active) to bill now.');
    const start = school.plan.currentPeriodStart ? new Date(school.plan.currentPeriodStart) : new Date();
    const end = school.plan.currentPeriodEnd ? new Date(school.plan.currentPeriodEnd) : addCycle(start, school.plan.billingCycle);
    const exists = await this.invoiceModel.exists({ school: school._id, periodStart: start, status: { $ne: 'void' } });
    if (exists) throw new BadRequestException('This period is already billed.');
    const inv = await this.issueInvoice(school, start, end);
    if (!inv) throw new BadRequestException('Nothing to bill: the price for this school is 0.');
    return inv;
  }

  /** Daily: end trials, bill new periods, mark late payers. Safe to run many times. */
  @Cron('0 15 1 * * *', { name: 'platform-billing' })
  async scheduledBilling() {
    if (!runsScheduledJobs()) return { skipped: true };
    return this.runBilling();
  }

  async runBilling(now = new Date()) {
    if (this.billingBusy) return { skipped: true };
    this.billingBusy = true;
    const out = { trialsEnded: 0, invoices: 0, pastDue: 0, suspended: 0 };
    try {
      const s = await this.getSettings();
      const schools = await this.schoolModel.find({ status: SchoolStatus.ACTIVE, plan: { $exists: true, $ne: null } });
      for (const school of schools as any[]) {
        try {
          const plan: SchoolPlan = school.plan;
          if (plan.status === 'pending') { await this.startPlan(school._id); continue; }
          if (['suspended', 'cancelled'].includes(plan.status)) continue;
          let changed = false;
          if (plan.status === 'trial' && plan.trialEndsAt && new Date(plan.trialEndsAt) <= now && !s.billAfterTrial) {
            plan.status = 'trial_ended'; out.trialsEnded++;
            school.plan = plan; school.markModified('plan'); await school.save(); this.forget(school.code);
            continue;
          }
          if (plan.status === 'trial_ended') continue;
          if (plan.status === 'trial' && plan.trialEndsAt && new Date(plan.trialEndsAt) <= now) {
            plan.status = 'active';
            plan.currentPeriodStart = new Date(plan.trialEndsAt);
            plan.currentPeriodEnd = addCycle(plan.currentPeriodStart, plan.billingCycle);
            changed = true; out.trialsEnded++;
            school.plan = plan; school.markModified('plan'); await school.save();
            if (await this.issueInvoice(school, plan.currentPeriodStart, plan.currentPeriodEnd)) out.invoices++;
          }
          // catch up periods that ended (at most 12 per run)
          for (let i = 0; i < 12 && plan.status !== 'trial' && plan.currentPeriodEnd && new Date(plan.currentPeriodEnd) <= now; i++) {
            plan.currentPeriodStart = new Date(plan.currentPeriodEnd);
            plan.currentPeriodEnd = addCycle(plan.currentPeriodStart, plan.billingCycle);
            school.plan = plan; school.markModified('plan'); await school.save();
            if (await this.issueInvoice(school, plan.currentPeriodStart, plan.currentPeriodEnd)) out.invoices++;
            changed = true;
          }
          // late payers
          const late = await this.invoiceModel.exists({ school: school._id, status: 'due', dueDate: { $lt: addDays(now, -s.graceDays) } });
          if (late && plan.status === 'active') {
            plan.status = 'past_due'; changed = true; out.pastDue++;
            if (s.autoSuspend) { school.status = SchoolStatus.SUSPENDED; out.suspended++; }
          }
          if (changed) { school.plan = plan; school.markModified('plan'); await school.save(); this.forget(school.code); }
        } catch (e: any) { this.logger.warn(`billing ${school.code}: ${e?.message}`); }
      }
    } finally { this.billingBusy = false; }
    return out;
  }

  async listInvoices(q: { status?: string; school?: string; search?: string; page?: number; limit?: number }) {
    const f: any = {};
    if (q.status === 'overdue') { f.status = 'due'; f.dueDate = { $lt: new Date() }; }
    else if (q.status) f.status = q.status;
    if (q.school && Types.ObjectId.isValid(q.school)) f.school = new Types.ObjectId(q.school);
    if (q.search?.trim()) { const rx = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ number: rx }, { schoolName: rx }, { schoolCode: rx }]; }
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(100, Math.max(1, Number(q.limit) || 25));
    const [data, total, sums] = await Promise.all([
      this.invoiceModel.find(f).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.invoiceModel.countDocuments(f),
      this.invoiceModel.aggregate([{ $group: { _id: { status: '$status', late: { $and: [{ $eq: ['$status', 'due'] }, { $lt: ['$dueDate', new Date()] }] } }, n: { $sum: 1 }, total: { $sum: '$total' } } }]),
    ]);
    const totals: any = { due: 0, overdue: 0, paid: 0, dueCount: 0, overdueCount: 0 };
    for (const s of sums) {
      if (s._id.status === 'paid') totals.paid += s.total;
      if (s._id.status === 'due') { totals.due += s.total; totals.dueCount += s.n; if (s._id.late) { totals.overdue += s.total; totals.overdueCount += s.n; } }
    }
    return { data, total, page, totalPages: Math.ceil(total / limit), totals: { ...totals, due: round(totals.due), overdue: round(totals.overdue), paid: round(totals.paid) } };
  }

  async markInvoice(id: string, action: 'paid' | 'void' | 'due', dto: any = {}) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Invoice not found');
    const inv: any = await this.invoiceModel.findById(id);
    if (!inv) throw new NotFoundException('Invoice not found');
    if (action === 'paid') {
      if (inv.status === 'void') throw new BadRequestException('This invoice was cancelled');
      inv.status = 'paid'; inv.paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();
      inv.paymentMethod = String(dto.paymentMethod || 'bank').slice(0, 30); inv.reference = String(dto.reference || '').slice(0, 80);
    } else if (action === 'void') {
      if (inv.status === 'paid') throw new BadRequestException('A paid invoice cannot be cancelled. Mark it unpaid first.');
      inv.status = 'void'; if (dto.reason) inv.notes = `${inv.notes || ''} · Cancelled: ${String(dto.reason).slice(0, 200)}`;
    } else {
      inv.status = 'due'; inv.paidAt = undefined; inv.paymentMethod = undefined; inv.reference = undefined;
    }
    await inv.save();
    // a school with nothing late any more is back to active
    const school: any = await this.schoolModel.findById(inv.school);
    if (school?.plan) {
      const s = await this.getSettings();
      const late = await this.invoiceModel.exists({ school: school._id, status: 'due', dueDate: { $lt: addDays(new Date(), -s.graceDays) } });
      if (!late && school.plan.status === 'past_due') { school.plan.status = 'active'; school.markModified('plan'); await school.save(); this.forget(school.code); }
    }
    return inv.toObject();
  }

  // ───────────────────────── overviews ─────────────────────────

  async schools(q: { search?: string; status?: string; planStatus?: string; page?: number; limit?: number }) {
    const f: any = {};
    if (q.status) f.status = q.status;
    if (q.planStatus) f['plan.status'] = q.planStatus;
    if (q.search?.trim()) { const rx = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); f.$or = [{ name: rx }, { code: rx }, { email: rx }, { 'pendingAdmin.email': rx }]; }
    const page = Math.max(1, Number(q.page) || 1), limit = Math.min(100, Math.max(1, Number(q.limit) || 25));
    const [rows, total] = await Promise.all([
      this.schoolModel.find(f).select('name code email phone city status plan createdAt approvedAt pendingAdmin.firstName pendingAdmin.lastName pendingAdmin.email settings.currency').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.schoolModel.countDocuments(f),
    ]);
    const due = await this.invoiceModel.aggregate([{ $match: { status: 'due', school: { $in: rows.map((r: any) => r._id) } } }, { $group: { _id: '$school', total: { $sum: '$total' }, n: { $sum: 1 } } }]);
    const dueMap = new Map(due.map((d: any) => [String(d._id), d]));
    const s = await this.getSettings();
    const data = rows.map((r: any) => {
      const plan = r.plan;
      return {
        ...r,
        admin: r.pendingAdmin ? { name: `${r.pendingAdmin.firstName || ''} ${r.pendingAdmin.lastName || ''}`.trim(), email: r.pendingAdmin.email } : null,
        pendingAdmin: undefined,
        planName: plan?.planName || (plan ? 'Custom' : 'All modules (legacy)'),
        planStatus: plan?.status || (r.status === 'active' ? 'active' : r.status),
        modules: plan ? this.enabledFor(plan, s) : ALL_MODULE_KEYS,
        trialDaysLeft: plan?.status === 'trial' && plan.trialEndsAt ? Math.max(0, Math.ceil((new Date(plan.trialEndsAt).getTime() - Date.now()) / 86_400_000)) : null,
        due: round(dueMap.get(String(r._id))?.total || 0),
      };
    });
    return { data, total, page, totalPages: Math.ceil(total / limit) };
  }

  async school(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException('School not found');
    const school: any = await this.schoolModel.findById(id).select('-pendingAdmin.passwordHash').lean();
    if (!school) throw new NotFoundException('School not found');
    const invoices = await this.invoiceModel.find({ school: school._id }).sort({ createdAt: -1 }).limit(24).lean();
    return { school, plan: await this.schoolPlanView(school), invoices };
  }

  async overview() {
    const now = new Date();
    const monthAgo = addDays(now, -30);
    const [byStatus, byPlan, newSchools, inv, paid30, recent, schoolsWithPlan] = await Promise.all([
      this.schoolModel.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
      this.schoolModel.aggregate([{ $match: { status: SchoolStatus.ACTIVE } }, { $group: { _id: { $ifNull: ['$plan.status', 'active'] }, n: { $sum: 1 } } }]),
      this.schoolModel.countDocuments({ createdAt: { $gte: monthAgo } }),
      this.invoiceModel.aggregate([{ $match: { status: 'due' } }, { $group: { _id: { $lt: ['$dueDate', now] }, n: { $sum: 1 }, total: { $sum: '$total' } } }]),
      this.invoiceModel.aggregate([{ $match: { status: 'paid', paidAt: { $gte: monthAgo } } }, { $group: { _id: null, total: { $sum: '$total' } } }]),
      this.schoolModel.find({}).select('name code status plan.status plan.planName createdAt').sort({ createdAt: -1 }).limit(6).lean(),
      this.schoolModel.find({ status: SchoolStatus.ACTIVE, 'plan.status': { $in: ['active', 'past_due'] } }).select('plan code').lean(),
    ]);
    // monthly recurring revenue: what active schools pay per month
    let mrr = 0;
    for (const sc of schoolsWithPlan as any[]) {
      try { const q = await this.quote({ ...sc.plan }); mrr += sc.plan.billingCycle === 'yearly' ? q.total / 12 : q.total; } catch { /* skip */ }
    }
    const st = Object.fromEntries(byStatus.map((b: any) => [b._id, b.n]));
    const pl = Object.fromEntries(byPlan.map((b: any) => [b._id, b.n]));
    const s = await this.getSettings();
    return {
      currency: s.currency,
      schools: { total: Object.values(st).reduce((a: number, b: any) => a + b, 0), active: st[SchoolStatus.ACTIVE] || 0, pending: st[SchoolStatus.PENDING_APPROVAL] || 0, suspended: st[SchoolStatus.SUSPENDED] || 0, rejected: st[SchoolStatus.REJECTED] || 0, newLast30: newSchools },
      plans: { trial: pl.trial || 0, active: pl.active || 0, pastDue: pl.past_due || 0 },
      money: {
        mrr: round(mrr),
        due: round(inv.reduce((t: number, x: any) => t + x.total, 0)),
        overdue: round(inv.find((x: any) => x._id === true)?.total || 0),
        overdueCount: inv.find((x: any) => x._id === true)?.n || 0,
        paidLast30: round(paid30[0]?.total || 0),
      },
      recent,
    };
  }

  /** Everything the public home page needs (no secrets). */
  async publicCatalog() {
    const [s, modules, plans] = await Promise.all([this.getSettings(), this.listModules(true), this.listPlans(true)]);
    return {
      brandName: s.brandName, tagline: s.tagline, currency: s.currency, trialDays: s.trialDays, trialAllModules: s.trialAllModules,
      yearlyDiscountPercent: s.yearlyDiscountPercent, taxPercent: s.taxPercent, taxLabel: s.taxLabel,
      home: s.home, products: s.products.filter(p => p.enabled),
      tuitionEnabled: s.tuition.enabled && s.products.find(p => p.key === 'tuition')?.enabled !== false,
      modules: modules.map((m: any) => ({ key: m.key, name: m.name, description: m.description, icon: m.icon, category: m.category, core: m.core, price: m.price, priceType: m.priceType, highlights: m.highlights })),
      plans: plans.map((p: any) => ({ key: p.key, name: p.name, tagline: p.tagline, description: p.description, modules: p.modules, monthlyPrice: p.monthlyPrice, yearlyPrice: p.yearlyPrice, maxStudents: p.maxStudents, highlight: p.highlight })),
    };
  }

  /** For a signed-in school: what they're on and which modules they can use. */
  async myPlan(schoolCode: string) {
    const school: any = await this.schoolModel.findOne({ code: schoolCode }).select('-pendingAdmin.passwordHash').lean();
    if (!school) throw new NotFoundException('School not found');
    await this.enabledModules(schoolCode);
    const fresh: any = await this.schoolModel.findById(school._id).select('-pendingAdmin.passwordHash').lean();
    const view: any = await this.schoolPlanView(fresh);
    const invoices = await this.invoiceModel.find({ school: school._id, status: { $ne: 'void' } }).sort({ createdAt: -1 }).limit(12).lean();
    const modules = await this.listModules(true);
    return { ...view, invoices, catalog: modules.map((m: any) => ({ key: m.key, name: m.name, description: m.description, icon: m.icon, price: m.price, priceType: m.priceType, core: m.core })) };
  }

  /** API path → module, for the access check. */
  static moduleForPath(path: string, method: string): ModuleDef | null {
    const seg = (path.split('?')[0].replace(/^\/?api\/v\d+\//, '').split('/')[0] || '').toLowerCase();
    if (!seg) return null;
    for (const m of MODULE_CATALOG) {
      if (m.api.includes(seg)) return m.writeOnly && method === 'GET' ? null : m;
    }
    return null;
  }
}
