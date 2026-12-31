import { schoolDay, endOfSchoolDay, todayIn, dayKey } from './school-day';

describe('schoolDay', () => {
  it('turns a calendar date into 00:00 UTC', () => {
    expect(schoolDay('2026-12-27')!.toISOString()).toBe('2026-12-27T00:00:00.000Z');
    expect(schoolDay('2026-12-27T00:00:00.000Z')!.toISOString()).toBe('2026-12-27T00:00:00.000Z');
  });
  it('rounds a midnight saved in another time zone to its own day', () => {
    expect(dayKey(schoolDay('2026-12-26T21:00:00.000Z')!)).toBe('2026-12-27'); // Riyadh midnight
    expect(dayKey(schoolDay('2026-12-26T18:30:00.000Z')!)).toBe('2026-12-27'); // India midnight
    expect(dayKey(schoolDay('2026-12-27T05:00:00.000Z')!)).toBe('2026-12-27'); // New York midnight
  });
  it('refuses impossible dates', () => {
    expect(schoolDay('2026-02-30')).toBeNull();
    expect(schoolDay('nonsense')).toBeNull();
    expect(schoolDay('')).toBeNull();
  });
  it('end of day is the last millisecond', () => {
    expect(endOfSchoolDay(schoolDay('2026-12-27')!).toISOString()).toBe('2026-12-27T23:59:59.999Z');
  });
  it("today follows the school's clock, not the server's", () => {
    const at = new Date('2026-12-31T20:00:00Z');            // 1 Jan 01:30 in India, 31 Dec 23:00 in Riyadh
    expect(dayKey(todayIn('Asia/Kolkata', at))).toBe('2027-01-01');
    expect(dayKey(todayIn('Asia/Riyadh', at))).toBe('2026-12-31');
  });
});
