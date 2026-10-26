// 日期工具。所有 "date" 都是 YYYY-MM-DD 字符串，按配置时区和一天分界小时算出。
// 日期运算统一按 UTC 午夜处理，避免本机时区干扰。

export type DateStr = string;

const DAY_MS = 86_400_000;

export interface DayConfig {
  timeZone: string;
  /** 0-23，凌晨这个小时之前算前一天 */
  dayStartHour: number;
}

/** 某个时刻属于哪一天 */
export function dayOf(instant: Date, cfg: DayConfig): DateStr {
  const shifted = new Date(instant.getTime() - cfg.dayStartHour * 3_600_000);
  // en-CA 的日期格式就是 YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: cfg.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(shifted);
}

function toUtc(d: DateStr): number {
  const [y, m, day] = d.split("-").map(Number);
  return Date.UTC(y!, m! - 1, day!);
}

function fromUtc(ms: number): DateStr {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(d: DateStr, n: number): DateStr {
  return fromUtc(toUtc(d) + n * DAY_MS);
}

/** b - a，单位天 */
export function diffDays(a: DateStr, b: DateStr): number {
  return Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
}

/** 所在周的周一 */
export function weekStart(d: DateStr): DateStr {
  const dow = new Date(toUtc(d)).getUTCDay(); // 0=周日
  const offset = dow === 0 ? 6 : dow - 1;
  return addDays(d, -offset);
}

export function minDate(a: DateStr, b: DateStr): DateStr {
  return a < b ? a : b;
}

export function maxDate(a: DateStr, b: DateStr): DateStr {
  return a > b ? a : b;
}

export function isDateStr(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(toUtc(s)) === s;
}
