// One date voice for everything people read in the app, modelled on Mail and
// Notes: "Nov 28" this year, "Nov 28, 2025" otherwise, times as "2:30 PM".
// Exports and logs keep their own machine-stable formats (see history.ts).

const asDate = (value: Date | number) => (typeof value === 'number' ? new Date(value) : value);

type RangeDateTimeFormat = Intl.DateTimeFormat & {
  formatRange?: (a: Date, b: Date) => string;
};

let cachedDaySameYear: RangeDateTimeFormat | null = null;
let cachedDayWithYear: RangeDateTimeFormat | null = null;
let cachedTime: Intl.DateTimeFormat | null = null;
let cachedDayTimeSameYear: Intl.DateTimeFormat | null = null;
let cachedDayTimeWithYear: Intl.DateTimeFormat | null = null;

function dayFormatter(sameYear: boolean): RangeDateTimeFormat {
  if (sameYear) {
    return (cachedDaySameYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }) as RangeDateTimeFormat);
  }
  return (cachedDayWithYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) as RangeDateTimeFormat);
}

function timeFormatter(): Intl.DateTimeFormat {
  return (cachedTime ??= new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }));
}

function dayTimeFormatter(sameYear: boolean): Intl.DateTimeFormat {
  if (sameYear) {
    return (cachedDayTimeSameYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
  }
  return (cachedDayTimeWithYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }));
}

/** `Nov 28`, or `Nov 28, 2025` outside the current year. */
export function formatDay(value: Date | number, now = new Date()): string {
  const date = asDate(value);
  return dayFormatter(date.getFullYear() === now.getFullYear()).format(date);
}

/** `Dec 4 – 10`: shared month and year are written once. */
export function formatDayRange(start: Date | number, end: Date | number, now = new Date()): string {
  const from = asDate(start);
  const to = asDate(end);
  const nowYear = now.getFullYear();
  const format = dayFormatter(from.getFullYear() === nowYear && to.getFullYear() === nowYear);
  return format.formatRange ? format.formatRange(from, to) : `${formatDay(from, now)} – ${formatDay(to, now)}`;
}

/** `2:30 PM`. */
export function formatTime(value: Date | number): string {
  return timeFormatter().format(asDate(value));
}

/** `Aug 31, 2:30 PM`, or `Aug 31, 2025, 2:30 PM` outside the current year. */
export function formatDayTime(value: Date | number, now = new Date()): string {
  const date = asDate(value);
  return dayTimeFormatter(date.getFullYear() === now.getFullYear()).format(date);
}
