const DAY = 86_400;

export function formatNumber(
  value: number | bigint,
  maxFractionDigits = 2,
  locale = "en-US",
): string {
  if (typeof value === "number" && !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: maxFractionDigits }).format(value);
}

export function formatAmount(value: number, maxFractionDigits = 6, locale = "en-US"): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
  }).format(value);
}

export function percent(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export function ratio(part: number, whole: number): string {
  return whole > 0 ? percent(part / whole) : "—";
}

export function shortDate(unixSeconds: number, locale = "en-US"): string {
  return new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).format(
    unixSeconds * 1000,
  );
}

export function dateTime(unixSeconds: number, locale = "en-US"): string {
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(unixSeconds * 1000);
}

export function whenDue(dueUnix: number, nowUnixSec: number, locale = "en-US"): string {
  const diff = dueUnix - nowUnixSec;
  if (diff <= 0) return "now";
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (diff < 3600) return rtf.format(Math.max(1, Math.round(diff / 60)), "minute");
  if (diff < DAY) return rtf.format(Math.round(diff / 3600), "hour");
  if (diff < 45 * DAY) return rtf.format(Math.round(diff / DAY), "day");
  if (diff < 365 * DAY) return rtf.format(Math.round(diff / (30 * DAY)), "month");
  return rtf.format(Math.round(diff / (365 * DAY)), "year");
}

export function truncateAddress(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}
