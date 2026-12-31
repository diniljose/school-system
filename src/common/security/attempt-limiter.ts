import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Slows down password guessing and form flooding, kept in memory (one server).
 *  - wrong passwords: after `perKey` failures for the same account from the same address in the window,
 *    that account is paused for that address; after `perIp` failures from one address (any accounts),
 *    the address is paused. A correct login clears the account's count.
 *  - public forms (sign-up, forgot / reset password): at most `perIp` requests per address in the window.
 * Behind a proxy (nginx), set TRUST_PROXY=1 so the real visitor address is used.
 */
export class AttemptLimiter {
  private hits = new Map<string, number[]>();
  private sweepAt = 0;

  constructor(private readonly windowMs: number, private readonly perKey: number, private readonly perIp: number) {}

  private recent(key: string, now: number) {
    const list = (this.hits.get(key) || []).filter(t => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
    return list;
  }

  private sweep(now: number) {
    if (now < this.sweepAt) return;
    this.sweepAt = now + 60_000;
    for (const k of [...this.hits.keys()]) this.recent(k, now);
  }

  private stop(list: number[], now: number, what: string): never {
    const wait = Math.max(1, Math.ceil((this.windowMs - (now - list[0])) / 60_000));
    throw new HttpException({ statusCode: 429, error: 'Too Many Requests', message: `${what} Please try again in ${wait} minute${wait === 1 ? '' : 's'}.` }, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** before checking a password */
  checkLogin(ip: string, account: string) {
    const now = Date.now(); this.sweep(now);
    const a = this.recent(`a:${ip}:${account}`, now), i = this.recent(`i:${ip}`, now);
    if (a.length >= this.perKey) this.stop(a, now, 'Too many wrong passwords for this account.');
    if (i.length >= this.perIp) this.stop(i, now, 'Too many sign-in attempts from this device.');
  }
  failedLogin(ip: string, account: string) {
    const now = Date.now();
    for (const k of [`a:${ip}:${account}`, `i:${ip}`]) this.hits.set(k, [...this.recent(k, now), now]);
  }
  goodLogin(ip: string, account: string) { this.hits.delete(`a:${ip}:${account}`); }

  /** a public form (sign-up, forgot / reset password) */
  checkForm(ip: string, form: string) {
    const now = Date.now(); this.sweep(now);
    const key = `f:${form}:${ip}`, list = this.recent(key, now);
    if (list.length >= this.perIp) this.stop(list, now, 'Too many requests.');
    this.hits.set(key, [...list, now]);
  }
}

export function clientIp(req: any): string {
  return String(req?.ip || req?.socket?.remoteAddress || 'unknown');
}
