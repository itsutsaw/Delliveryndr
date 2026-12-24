import type { Slot } from './types.ts';

// Delivery-date rules: today to 3 days ahead, never Sunday, India time.
const DAY = 86_400_000;
const IST = 5.5 * 3_600_000;
export const MAX_DAYS_AHEAD = 3;
/** Latest IST hour at which a same-day slot may still be booked (our assumption). */
const SAME_DAY_CUTOFF: Record<Slot, number> = { morning: 8, afternoon: 11, evening: 15 };

export const istDate = (now: Date) => new Date(now.getTime() + IST).toISOString().slice(0, 10);
export const istHour = (now: Date) => new Date(now.getTime() + IST).getUTCHours();
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
export const weekday = (d: string) => new Date(d).getUTCDay();
export const diffDays = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

export type DateProblem = 'past' | 'too_far' | 'sunday' | 'slot_passed';

export function dateProblem(date: string, slot: Slot | undefined, now: Date): DateProblem | null {
  const ahead = diffDays(istDate(now), date);
  if (ahead < 0) return 'past';
  if (ahead > MAX_DAYS_AHEAD) return 'too_far';
  if (weekday(date) === 0) return 'sunday';
  if (ahead === 0 && istHour(now) >= SAME_DAY_CUTOFF[slot ?? 'evening']) return 'slot_passed';
  return null;
}

/** Dates we can offer, soonest first, starting tomorrow. */
export function bookableDates(now: Date): string[] {
  return [1, 2, 3].map((n) => addDays(istDate(now), n)).filter((d) => weekday(d) !== 0);
}
/** Customers are not messaged first between 9 PM and 8 AM, India time. */
export function isQuietTime(now: Date): boolean {
  const hour = istHour(now);
  return hour >=21 || hour <=7;
}
