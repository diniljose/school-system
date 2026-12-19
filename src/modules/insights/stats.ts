/** Small, dependency-free statistics used by the student and teacher analysis. */

export const round1 = (x: number) => Math.round(x * 10) / 10;
export const clamp = (x: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));

export function mean(xs: number[]): number | null {
  const v = xs.filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function stdDev(xs: number[]): number | null {
  const v = xs.filter(Number.isFinite);
  if (v.length < 2) return null;
  const m = mean(v)!;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

/** Least-squares slope per step (points are evenly spaced exams). */
export function slope(ys: number[]): number | null {
  const v = ys.filter(Number.isFinite);
  const n = v.length;
  if (n < 2) return null;
  const mx = (n - 1) / 2, my = mean(v)!;
  let num = 0, den = 0;
  v.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
  return den ? num / den : 0;
}

export type Trend = 'up' | 'down' | 'steady' | 'new';

/** Direction of the last few results. 2.5 points per exam is roughly one grade band over a year. */
export function trendOf(ys: number[], last = 4, step = 2.5): { trend: Trend; perExam: number | null } {
  const v = ys.filter(Number.isFinite).slice(-last);
  if (v.length < 3) return { trend: 'new', perExam: null }; // two exams are too few to call a trend
  const s = slope(v)!;
  return { trend: s >= step ? 'up' : s <= -step ? 'down' : 'steady', perExam: round1(s) };
}

export const pct = (obtained: number, max: number) => (max > 0 ? (obtained / max) * 100 : NaN);

/** Weighted average over the parts that exist; returns null when too little of the weight is available. */
export function weighted(parts: { value: number | null | undefined; weight: number }[], minShare = 0.5): number | null {
  const total = parts.reduce((a, p) => a + p.weight, 0);
  const have = parts.filter(p => p.value != null && Number.isFinite(p.value as number));
  const w = have.reduce((a, p) => a + p.weight, 0);
  if (!w || w / total < minShare) return null;
  return have.reduce((a, p) => a + (p.value as number) * p.weight, 0) / w;
}

export function band(score: number, cuts: [number, string][], fallback: string): string {
  for (const [c, label] of cuts) if (score >= c) return label;
  return fallback;
}

/** "Jun 2026" style label used on charts. */
export function monthLabel(d: Date | string | null | undefined): string {
  if (!d) return '';
  const x = new Date(d);
  return isNaN(x.getTime()) ? '' : x.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}
