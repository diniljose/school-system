import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, Observable, tap } from 'rxjs';
import { TenantDatabaseService } from '../../database/tenant-database.service';

/**
 * Short-lived shared answers for the heavy school-wide summaries (dashboard numbers, fee totals,
 * class sizes, year progress, who owes money).
 *
 * - Identical requests arriving together are worked out once and shared ("single flight"):
 *   50 people opening the dashboard at 8 am cost one database run, not 50.
 * - An answer is kept for up to KEEP_MS per school and role.
 * - Every school database holds a small "data version" counter. Any change made in the school
 *   (POST / PUT / PATCH / DELETE, the timed billing job …) raises it, and every cached answer is
 *   tied to the version it was made from. So nobody sees numbers older than a change, whichever
 *   server process or worker made it.
 */
const KEEP_MS = 60_000;
const MAX_ENTRIES = 2_000;
const ROUTES = [
  /\/dashboard\/stats$/,
  /\/fee-analytics$/,
  /\/fee-analytics\/details$/,
  /\/structure\/classes$/,
  /\/year-end\/overview$/,
  /\/fee-collection\/students$/,
];
const VERSION_ID = 'data-version';

type Entry = { at: number; value?: unknown; pending?: Promise<unknown> };

@Injectable()
export class SchoolCacheInterceptor implements NestInterceptor {
  private static entries = new Map<string, Entry>();
  private static tenantDb?: TenantDatabaseService;
  private static readonly log = new Logger('SchoolCache');

  constructor(tenantDb: TenantDatabaseService) {
    SchoolCacheInterceptor.tenantDb = tenantDb;
  }

  private static async counters(school: string, conn?: any): Promise<any | null> {
    if (conn?.collection) return conn.collection('counters');
    const db = SchoolCacheInterceptor.tenantDb;
    if (!db) return null;
    const Fee: any = await db.getTenantModel<any>(school, 'Fee');
    return Fee.db.collection('counters');
  }

  /** The school's current data version (0 if never changed, -1 if it can't be read). */
  private static async version(school: string): Promise<number> {
    try {
      const c = await SchoolCacheInterceptor.counters(school);
      if (!c) return -1;
      const doc = await c.findOne({ _id: VERSION_ID });
      return Number(doc?.v) || 0;
    } catch {
      return -1;
    }
  }

  /** Something changed in this school: older shared answers no longer count (in every process). */
  static async clear(school: string, conn?: any): Promise<void> {
    for (const k of SchoolCacheInterceptor.entries.keys()) if (k.startsWith(`${school}|`)) SchoolCacheInterceptor.entries.delete(k);
    try {
      const c = await SchoolCacheInterceptor.counters(school, conn);
      await c?.updateOne({ _id: VERSION_ID }, { $inc: { v: 1 } }, { upsert: true });
    } catch (e: any) {
      SchoolCacheInterceptor.log.warn(`Could not raise the data version of ${school}: ${e?.message || e}`);
    }
  }

  /**
   * Work [make] out once for this school, [key] and data version, and share it with anyone asking
   * at the same time or within KEEP_MS. If the version can't be read, nothing is shared.
   */
  static async remember<T>(school: string, key: string, make: () => Promise<T> | PromiseLike<T>): Promise<T> {
    const v = await SchoolCacheInterceptor.version(school);
    if (v < 0) return make();
    const k = `${school}|${v}|${key}`;
    const now = Date.now();
    const hit = SchoolCacheInterceptor.entries.get(k);
    if (hit && (hit.pending || now - hit.at < KEEP_MS)) return (hit.pending ?? hit.value) as T;
    // Promise.resolve().then(): a mongoose query runs again for every .then(); this runs it exactly once
    const pending: Promise<T> = Promise.resolve().then(make);
    const entry: Entry = { at: now, pending };
    SchoolCacheInterceptor.entries.set(k, entry);
    pending.then(
      value => { if (SchoolCacheInterceptor.entries.get(k) === entry) SchoolCacheInterceptor.entries.set(k, { at: Date.now(), value }); },
      () => { if (SchoolCacheInterceptor.entries.get(k) === entry) SchoolCacheInterceptor.entries.delete(k); },
    );
    if (SchoolCacheInterceptor.entries.size > MAX_ENTRIES) {
      for (const [ek, e] of SchoolCacheInterceptor.entries) if (!e.pending && now - e.at >= KEEP_MS) SchoolCacheInterceptor.entries.delete(ek);
    }
    return pending;
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const school: string | undefined = req.user?.schoolCode;
    if (!school) return next.handle();
    const path: string = (req.originalUrl || req.url || '').split('?')[0];

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // raise the version once the change is finished (and also if it failed half-way)
      const done = () => void SchoolCacheInterceptor.clear(school);
      return next.handle().pipe(tap({ next: done, error: done }));
    }
    if (!ROUTES.some(r => r.test(path))) return next.handle();

    const key = `route|${req.user?.role || ''}|${req.originalUrl || req.url}`;
    return from(SchoolCacheInterceptor.remember(school, key, () => lastValueFrom(next.handle())));
  }
}
