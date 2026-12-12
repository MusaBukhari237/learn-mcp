// Money, number and date formatting for every widget, so one figure reads the same in a table,
// a tooltip and a chart. Intl formatters are slow to build, so each is made once and kept.
// Amounts are integers in the currency's minor unit: cents for USD, yen for JPY, fils for KWD.

let locale: string | undefined;
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** Apply the host's locale (hostContext.locale). A new locale drops the cached formatters. */
export function setLocale(next: string | undefined) {
  if (next === locale) return;
  locale = next;
  numberFormats.clear();
  dateFormats.clear();
}

function numbers(key: string, options: Intl.NumberFormatOptions) {
  const id = `${locale ?? ""}|${key}`;
  let format = numberFormats.get(id);
  if (!format) {
    try { format = new Intl.NumberFormat(locale, options); } catch { format = new Intl.NumberFormat(undefined, options); }
    numberFormats.set(id, format);
  }
  return format;
}

function dates(key: string, options: Intl.DateTimeFormatOptions) {
  const id = `${locale ?? ""}|${key}`;
  let format = dateFormats.get(id);
  if (!format) {
    try { format = new Intl.DateTimeFormat(locale, options); } catch { format = new Intl.DateTimeFormat(undefined, options); }
    dateFormats.set(id, format);
  }
  return format;
}

/** Digits after the decimal point in the currency's minor unit: 2 for USD, 0 for JPY, 3 for KWD. */
export function minorDigits(currency: string) {
  return numbers(`digits:${currency}`, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** A whole-number amount in minor units as a number of major units (825 cents is 8.25). */
export function toMajor(minor: number, currency: string) {
  return minor / 10 ** minorDigits(currency);
}

/** Money for a minor-unit amount. `whole` drops the decimals when there are none to show ($133,000). */
export function money(minor: number, currency = "USD", whole = false) {
  const major = toMajor(minor, currency);
  if (whole && Number.isInteger(major)) {
    return numbers(`whole:${currency}`, { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(major);
  }
  return numbers(`money:${currency}`, { style: "currency", currency }).format(major);
}

/** Short money for chart axes: $1.5K, $2M. */
export function compactMoney(minor: number, currency = "USD", fractionDigits = 1) {
  return numbers(`compact:${currency}:${fractionDigits}`, {
    style: "currency", currency, notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: fractionDigits,
  }).format(toMajor(minor, currency));
}

export const count = (n: number) => numbers("count", {}).format(n);

/** A percentage given as 12.5 (not 0.125), with a fixed number of digits. */
export function percent(value: number, digits = 1) {
  return numbers(`percent:${digits}`, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) + "%";
}

// ---- Dates. An ISO calendar day ("2026-09-30") or month ("2026-09") names a place on the
// calendar, not a moment. It is formatted in UTC, or anyone west of Greenwich would see the day before.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;

function parse(iso: string): Date | null {
  const day = DAY.exec(iso);
  const month = day ? null : MONTH.exec(iso);
  const match = day ?? month;
  if (!match) return null;
  const [year, monthIndex, dayOfMonth] = [Number(match[1]), Number(match[2]) - 1, day ? Number(match[3]) : 1];
  const date = new Date(Date.UTC(year, monthIndex, dayOfMonth));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === monthIndex && date.getUTCDate() === dayOfMonth;
  return valid ? date : null;
}

/** "Sep 2" (or "Sep 2, 2026" with the year). Text that is not an ISO date comes back unchanged. */
export function formatDay(iso: string, withYear = false) {
  const date = parse(iso);
  if (!date) return iso;
  return dates(withYear ? "day-year" : "day", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" }).format(date);
}

/** "Sep 2026", or "Sep" without the year. */
export function formatMonth(iso: string, withYear = true) {
  const date = parse(iso);
  if (!date) return iso;
  return dates(withYear ? "month-year" : "month", { month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" }).format(date);
}

export const isMonth = (iso: string) => MONTH.test(iso) && parse(iso) !== null;

/** A day or a month, whichever the text is. */
export function formatDate(iso: string, withYear = false) {
  return isMonth(iso) ? formatMonth(iso, true) : formatDay(iso, withYear);
}

/** A sortable number for an ISO day or month. ISO dates without a time parse as UTC. */
export const dateKey = (iso: string) => parse(iso)?.getTime() ?? 0;

/** "2026-09" to "2026-12" as every month in between, so a month with no sales is shown as none. */
export function monthsBetween(first: string, last: string): string[] {
  const start = parse(first), end = parse(last);
  if (!start || !end || start > end) return [];
  const months: string[] = [];
  for (let at = start; at <= end; at = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))) {
    months.push(`${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return months;
}
