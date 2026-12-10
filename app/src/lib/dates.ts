// One date voice for everything people read in the app, modelled on Mail and
// Notes: "Nov 28" this year, "Nov 28, 2025" otherwise, times as "2:30 PM".
// Exports and logs keep their own machine-stable formats (see history.ts).

function sameYear(dates: Date[], now: Date): boolean {
  return dates.every(date => date.getFullYear() === now.getFullYear());
}

function dayOptions(dates: Date[], now: Date): Intl.DateTimeFormatOptions {
  return sameYear(dates, now)
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' };
}

const asDate = (value: Date | number) => (typeof value === 'number' ? new Date(value) : value);

/** `Nov 28`, or `Nov 28, 2025` outside the current year. */
export function formatDay(value: Date | number, now = new Date()): string {
  const date = asDate(value);
  return date.toLocaleDateString(undefined, dayOptions([date], now));
}

/** `Dec 4 – 10`: shared month and year are written once. */
export function formatDayRange(start: Date | number, end: Date | number, now = new Date()): string {
  const from = asDate(start);
  const to = asDate(end);
  const format = new Intl.DateTimeFormat(undefined, dayOptions([from, to], now)) as Intl.DateTimeFormat & {
    formatRange?: (a: Date, b: Date) => string;
  };
  return format.formatRange ? format.formatRange(from, to) : `${formatDay(from, now)} – ${formatDay(to, now)}`;
}

/** `2:30 PM`. */
export function formatTime(value: Date | number): string {
  return asDate(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** `Aug 31, 2:30 PM`, or `Aug 31, 2025, 2:30 PM` outside the current year. */
export function formatDayTime(value: Date | number, now = new Date()): string {
  const date = asDate(value);
  return date.toLocaleString([], { ...dayOptions([date], now), hour: 'numeric', minute: '2-digit' });
}
