/**
 * Calendar days as YYYY-MM-DD strings. A day is a date on a calendar, not a moment, so it has no
 * time zone. The user's time zone matters in one place only: which day it is now (dayOf).
 *
 * The arithmetic below holds a day as midnight UTC inside a Date and reads it back with the UTC
 * getters. That converts nothing: UTC has no daylight saving, so every day there is 24 hours long
 * and none is skipped, which is not true of the user's own zone.
 */
const DAY_MS = 86_400_000;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/** ISO numbering, as Intl uses it: Monday is 1, Sunday is 7. */
const MONDAY = 1;

const pad = (value: number, length: number) => String(value).padStart(length, '0');

/** The calendar day it is at this moment where the user is. */
export function dayOf(moment: Date): string {
  return `${pad(moment.getFullYear(), 4)}-${pad(moment.getMonth() + 1, 2)}-${pad(moment.getDate(), 2)}`;
}

/** How long until the next day starts where the user is: 23 or 25 hours at most clock changes. */
export function msUntilTomorrow(moment: Date): number {
  // The local constructor gives the first moment of the day even where the clocks skip midnight.
  const tomorrow = new Date(moment.getFullYear(), moment.getMonth(), moment.getDate() + 1);
  return Math.max(1, tomorrow.getTime() - moment.getTime());
}

/** The day as a number of days, or null when the text is not a real day (2025-02-29, 2026-13-01). */
function dayNumber(day: string): number | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  // Not Date.UTC, which reads the years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.toISOString().slice(0, 10) === day ? date.getTime() / DAY_MS : null;
}

function requireDayNumber(day: string): number {
  const number = dayNumber(day);
  if (number === null) throw new RangeError('Not a calendar day in the form YYYY-MM-DD.');
  return number;
}

export function isDay(text: string): boolean {
  return dayNumber(text) !== null;
}

export function addDays(day: string, count: number): string {
  return new Date((requireDayNumber(day) + count) * DAY_MS).toISOString().slice(0, 10);
}

/** The seven days of the week the day is in. `firstDay` is 1 for Monday to 7 for Sunday. */
export function weekOf(day: string, firstDay: number): string[] {
  const weekday = new Date(requireDayNumber(day) * DAY_MS).getUTCDay();
  const start = addDays(day, -((weekday - firstDay + 7) % 7));
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** The user's locale from the browser, or undefined (the runtime's own) when it is not usable. */
export function userLocale(): string | undefined {
  try {
    return new Intl.Locale(navigator.language).toString();
  } catch (err) {
    // Intl.Locale throws RangeError for a malformed tag and TypeError for a missing one. The
    // runtime's default locale is right for both. Anything else is a bug and is rethrown.
    if (!(err instanceof RangeError || err instanceof TypeError)) throw err;
    return undefined;
  }
}

/** Week information is newer than the TypeScript library in use, and not in every browser. */
interface LocaleWithWeek extends Intl.Locale {
  getWeekInfo?: () => { firstDay: number };
  /** The same as a property, in earlier versions of some browsers. */
  weekInfo?: { firstDay: number };
}

/** The first day of the week in this locale, 1 (Monday) to 7 (Sunday); Monday when not known. */
export function firstDayOfWeek(locale: string | undefined): number {
  if (!locale) return MONDAY;
  const info: LocaleWithWeek = new Intl.Locale(locale);
  return (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay ?? MONDAY;
}

export type DayStyle = 'full' | 'withoutYear' | 'weekday' | 'date';

const DAY_STYLES: Record<DayStyle, Intl.DateTimeFormatOptions> = {
  full: { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' },
  withoutYear: { weekday: 'long', month: 'long', day: 'numeric' },
  weekday: { weekday: 'long' },
  date: { month: 'short', day: 'numeric' },
};

/** The day in the user's locale: "Monday, March 2, 2026", "Monday, March 2", "Monday" or "Mar 2". */
export function formatDay(day: string, style: DayStyle, locale: string | undefined): string {
  const options = { ...DAY_STYLES[style], timeZone: 'UTC' };
  return new Intl.DateTimeFormat(locale, options).format(requireDayNumber(day) * DAY_MS);
}
