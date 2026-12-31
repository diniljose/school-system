/**
 * One school day = its calendar date at 00:00 UTC, whatever time zone the server or the teacher's device is in.
 * (Before this, "start of the day" was worked out in the server computer's own time zone, so the same day could be
 * saved as 27 Dec 00:00 UTC by one path and 26 Dec 21:00 UTC by another — two records for one day.)
 */
const DAY = 86_400_000;

/** 'YYYY-MM-DD', a Date, or an ISO date-time → that calendar day at 00:00 UTC (null when not a date) */
export function schoolDay(input: string | Date | number | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'string') {
    const m = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?$)/);
    if (m) {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const t = new Date(Date.UTC(y, mo - 1, d));
      return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t : null;
    }
  }
  const t = new Date(input as any);
  if (isNaN(+t)) return null;
  // a midnight saved in some time zone (21:00Z for UTC+3, 18:30Z for India, 05:00Z for UTC-5) rounds to its own day
  return new Date(Math.floor((+t + DAY / 2) / DAY) * DAY);
}

/** the day after (for "less than next day" range ends) */
export function nextSchoolDay(day: Date): Date { return new Date(+day + DAY); }

/** last moment of the day (for "up to and including" range ends) */
export function endOfSchoolDay(day: Date): Date { return new Date(+day + DAY - 1); }

/** 'YYYY-MM-DD' of a stored school day */
export function dayKey(day: Date): string { return new Date(day).toISOString().slice(0, 10); }

/** today's school day in a time zone (the school's own clock, not the server's) */
export function todayIn(tz?: string | null, now = new Date()): Date {
  const zone = tz || process.env.SCHOOL_TIMEZONE || 'Asia/Kolkata';
  let p: Record<string, string> = {};
  try {
    p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now).map(x => [x.type, x.value]));
  } catch { return todayIn('UTC', now); }
  return new Date(Date.UTC(+p['year'], +p['month'] - 1, +p['day']));
}
