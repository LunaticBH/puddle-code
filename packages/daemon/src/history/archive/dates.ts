/**
 * Dates in the archive file (memory and history M2). Always UTC, with fixed
 * English month names, never through a locale or the clock, so the same export
 * renders the same bytes on every host.
 */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** ISO 8601 as the export writes it, with an optional fraction and zone (none means UTC). */
const ISO =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/i;

/** Milliseconds since the epoch for an export time, or null when it is not one. */
export function parseExportTime(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const match = ISO.exec(raw.trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // Years before 1000 are refused, so Date.UTC never reads 0 to 99 as 1900 to 1999.
  if (year < 1000 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const base = Date.UTC(year, month - 1, day, hour, minute, second);
  // Date.UTC rolls 31 February into March, so a date that moved is refused.
  const check = new Date(base);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return applyZone(base, match[7]);
}

function applyZone(ms: number, zone: string | undefined): number | null {
  if (zone === undefined || zone.toUpperCase() === 'Z') return ms;
  const sign = zone.startsWith('-') ? -1 : 1;
  const digits = zone.slice(1).replace(':', '');
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2));
  if (hours > 23 || minutes > 59) return null;
  return ms - sign * (hours * 60 + minutes) * 60_000;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** `2026-03-03T10:21:55Z`: whole seconds, UTC, the form markers and front matter use. */
export function isoSeconds(ms: number): string | null {
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (!Number.isFinite(ms) || year < 1000 || year > 9999) return null;
  return (
    `${pad(year, 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}Z`
  );
}

/** `3 March 2026`. */
export function formatDay(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]!} ${date.getUTCFullYear()}`;
}

/** `3 March 2026, 10:21 UTC`. */
export function formatDayTime(ms: number): string {
  const date = new Date(ms);
  return `${formatDay(ms)}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}
