import { AsyncLocalStorage } from 'async_hooks';

/**
 * Which school database the current request belongs to.
 *
 * The store is opened for every request by `tenantContextMiddleware` and filled in by the
 * JWT strategy after the token is verified, so services can pick the school's own models
 * even when a method was not given a tenant context.
 */
export interface TenantRequestContext {
  schoolCode?: string;
  isTenantUser?: boolean;
}

export const tenantStore = new AsyncLocalStorage<TenantRequestContext>();

export function tenantContextMiddleware(_req: unknown, _res: unknown, next: () => void) {
  tenantStore.run({}, () => next());
}

/** Called after the JWT is verified. */
export function setRequestTenant(schoolCode?: string, isTenantUser?: boolean) {
  const store = tenantStore.getStore();
  if (store) {
    store.schoolCode = schoolCode || undefined;
    store.isTenantUser = !!isTenantUser;
  }
}

/** School code of the signed-in school user for this request (none for platform admins). */
export function currentSchoolCode(): string | undefined {
  const s = tenantStore.getStore();
  return s?.isTenantUser && s.schoolCode ? s.schoolCode : undefined;
}
