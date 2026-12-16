/** Timezone-aware day handling. Patient data is bucketed by the patient's local calendar day. */

export interface ParsedTs {
  ms: number;
  day: string;
  hour: number | null;
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function partsOf(ms: number, tz: string): { day: string; hour: number; minute: number } {
  const parts = formatter(tz).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
  };
}

export function tzOffsetMs(ms: number, tz: string): number {
  const p = formatter(tz).formatToParts(new Date(ms));
  const get = (type: string) => Number(p.find((x) => x.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Instant (ms) of a local wall-clock time in tz. */
export function localToMs(day: string, hh: number, mm: number, ss: number, tz: string): number {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh, mm, ss);
  const off1 = tzOffsetMs(guess, tz);
  const ms = guess - off1;
  const off2 = tzOffsetMs(ms, tz);
  return off2 === off1 ? ms : guess - off2;
}

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

export function parseTs(value: string, tz: string): ParsedTs | null {
  if (!value || typeof value !== "string") return null;
  const text = value.trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.exec(text);
  if (dateOnly) return { ms: localToMs(text, 0, 0, 0, tz), day: text, hour: null };

  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(text);
  if (naive && !HAS_ZONE.test(text)) {
    const [, day, hh, mm, ss] = naive;
    const midnight = hh === "00" && mm === "00" && (ss ?? "00") === "00";
    return {
      ms: localToMs(day!, Number(hh), Number(mm), Number(ss ?? 0), tz),
      day: day!,
      hour: midnight ? null : Number(hh),
    };
  }

  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  const p = partsOf(ms, tz);
  return { ms, day: p.day, hour: p.hour };
}

export function dayStartMs(day: string, tz: string): number {
  return localToMs(day, 0, 0, 0, tz);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + n));
  return dt.toISOString().slice(0, 10);
}

export function todayIn(tz: string, now = Date.now()): string {
  return partsOf(now, tz).day;
}

export function daysBetween(fromDay: string, toDay: string): string[] {
  const out: string[] = [];
  let cur = fromDay;
  for (let i = 0; i < 400 && cur <= toDay; i++) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function fmtDay(day: string, withYear = true): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${String(d).padStart(2, "0")} ${MONTHS[(m ?? 1) - 1]}${withYear ? ` ${y}` : ""}`;
}

export function fmtDateTime(ms: number, tz: string): string {
  const p = partsOf(ms, tz);
  return `${fmtDay(p.day)} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function ageYears(dob: string | undefined, onDay: string): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [by, bm, bd] = dob.split("-").map(Number);
  const [y, m, d] = onDay.split("-").map(Number);
  let age = y! - by!;
  if (m! < bm! || (m === bm && d! < bd!)) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

export function localHm(ms: number, tz: string): string {
  const p = partsOf(ms, tz);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}
