// react-query 的 key 和显示格式
export const keys = {
  overview: ["overview"] as const,
  journal: ["journal"] as const,
  kbTree: ["kb", "tree"] as const,
  kbFile: (path: string) => ["kb", "file", path] as const,
  kbSearch: (q: string) => ["kb", "search", q] as const,
  kbJobs: ["kb", "jobs"] as const,
  conversations: ["chat", "conversations"] as const,
  conversation: (id: string) => ["chat", "conversation", id] as const,
};

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO 时间 → 本地 HH:mm */
export function hhmm(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** ISO 时间 → 本地 M月D日 HH:mm */
export function shortTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
