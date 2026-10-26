// 展示用的文案和格式化。进度/象限的计算只用 @life/shared。
import {
  diffDays,
  type AnalysisStatus,
  type DecisionStatus,
  type EventSource,
  type GoalNode,
  type GoalStatus,
  type GoalView,
  type HabitPeriod,
  type OpinionSourceType,
  type ProgressField,
  type ProgressValue,
  type SubgoalKind,
} from "@life/shared";

export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  active: "进行中",
  paused: "暂停",
  done: "已完成",
  dropped: "已放弃",
};

export const KIND_LABELS: Record<SubgoalKind, string> = {
  one_time: "一次性",
  cumulative: "累积",
  habit: "习惯",
};

export const PERIOD_LABELS: Record<HabitPeriod, { every: string; current: string; unit: string }> = {
  day: { every: "每天", current: "今天", unit: "天" },
  week: { every: "每周", current: "本周", unit: "周" },
};

export const ANALYSIS_LABELS: Record<AnalysisStatus, string> = {
  pending: "分析中",
  done: "已分析",
  skipped: "未分析",
  failed: "分析失败",
};

export const EVENT_SOURCE_LABELS: Record<EventSource, string> = {
  user: "我",
  agent: "Agent",
  server_llm: "服务器模型",
};

export const FIELD_LABELS: Record<ProgressField, string> = {
  currentValue: "当前数值",
  manualProgress: "手动进度",
  status: "状态",
  weight: "权重",
};

export const DECISION_STATUS_LABELS: Record<DecisionStatus, string> = {
  open: "待决定",
  decided: "已决定",
  reviewed: "已复盘",
};

export const OPINION_SOURCE_LABELS: Record<OpinionSourceType, string> = {
  model: "模型",
  agent: "Agent",
  user: "我",
};

export function pct(progress: number): number {
  return Math.round(Math.min(1, Math.max(0, progress)) * 100);
}

/** 去掉多余小数 */
export function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return "";
  return String(Math.round(n * 100) / 100);
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/** 截止日期的相对描述 */
export function dueText(dueDate: string, today: string): string {
  const d = diffDays(today, dueDate);
  if (d === 0) return "今天截止";
  if (d > 0) return `还剩 ${d} 天`;
  return `已过期 ${-d} 天`;
}

/** 进度事件里的值转成可读文本 */
export function fmtEventValue(field: ProgressField, v: ProgressValue): string {
  if (v === null) return "空";
  if (field === "manualProgress" && typeof v === "number") return `${pct(v)}%`;
  if (field === "status" && typeof v === "string" && v in GOAL_STATUS_LABELS) {
    return GOAL_STATUS_LABELS[v as GoalStatus];
  }
  return typeof v === "number" ? fmtNum(v) : v;
}

/** 表单里的数字输入：空串为 null，非法为 undefined */
export function parseNum(s: string): number | null | undefined {
  const t = s.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

export interface GoalRef {
  goal: GoalView;
  parent: GoalNode | null;
}

/** id → 目标（含父目标），用于在记录、笔记里显示目标名 */
export function indexGoals(tree: GoalNode[] | undefined): Map<string, GoalRef> {
  const map = new Map<string, GoalRef>();
  for (const p of tree ?? []) {
    map.set(p.id, { goal: p, parent: null });
    for (const c of p.children) map.set(c.id, { goal: c, parent: p });
  }
  return map;
}

export function goalLabel(ref: GoalRef | undefined): string {
  if (!ref) return "未知目标";
  return ref.parent ? `${ref.parent.title} / ${ref.goal.title}` : ref.goal.title;
}

/** 按机器名分配稳定的徽标颜色（深浅模式都保证对比度） */
const MACHINE_COLORS = [
  "bg-sky-100 text-sky-900 dark:bg-sky-900/60 dark:text-sky-100",
  "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/60 dark:text-emerald-100",
  "bg-amber-100 text-amber-900 dark:bg-amber-900/60 dark:text-amber-100",
  "bg-rose-100 text-rose-900 dark:bg-rose-900/60 dark:text-rose-100",
  "bg-violet-100 text-violet-900 dark:bg-violet-900/60 dark:text-violet-100",
  "bg-teal-100 text-teal-900 dark:bg-teal-900/60 dark:text-teal-100",
  "bg-orange-100 text-orange-900 dark:bg-orange-900/60 dark:text-orange-100",
  "bg-fuchsia-100 text-fuchsia-900 dark:bg-fuchsia-900/60 dark:text-fuchsia-100",
];

export function machineColor(name: string): string {
  if (name === "web") return "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100";
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return MACHINE_COLORS[h % MACHINE_COLORS.length]!;
}

/** 下载一个 Blob */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
