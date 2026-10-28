// 进度、象限、连续打卡、每日任务。前后端和 MCP 只用这里的实现。
import { addDays, diffDays, maxDate, minDate, weekStart, type DateStr } from "./date.ts";
import type {
  DailyTask,
  Goal,
  GoalNode,
  GoalView,
  HabitPeriod,
  HabitStats,
  Quadrant,
} from "./schemas.ts";

/** 计算 habit 进度只需要日期和数量 */
export interface HabitLog {
  date: DateStr;
  amount: number | null;
}

/** 有效紧急：urgent 为真，或截止日期在 7 天内（含已过期） */
export const URGENT_WITHIN_DAYS = 7;
/** 没有 endDate 的习惯按最近多少天算 */
export const HABIT_ROLLING_DAYS = 30;

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

// ---------- 象限 ----------

export function isEffectivelyUrgent(
  g: Pick<Goal, "urgent" | "dueDate">,
  today: DateStr,
): boolean {
  if (g.urgent) return true;
  if (!g.dueDate) return false;
  return diffDays(today, g.dueDate) <= URGENT_WITHIN_DAYS;
}

export function quadrantOf(
  g: Pick<Goal, "important" | "urgent" | "dueDate">,
  today: DateStr,
): Quadrant {
  const urgent = isEffectivelyUrgent(g, today);
  if (g.important) return urgent ? "Q1" : "Q2";
  return urgent ? "Q3" : "Q4";
}

export const QUADRANT_LABELS: Record<Quadrant, { title: string; hint: string }> = {
  Q1: { title: "重要且紧急", hint: "马上做" },
  Q2: { title: "重要不紧急", hint: "计划" },
  Q3: { title: "紧急不重要", hint: "快速处理" },
  Q4: { title: "不重要不紧急", hint: "有空再说" },
};

/** 把象限拆回 important/urgent 两个布尔值（用于看板拖动） */
export function quadrantFlags(q: Quadrant): { important: boolean; urgent: boolean } {
  return { important: q === "Q1" || q === "Q2", urgent: q === "Q1" || q === "Q3" };
}

// ---------- 习惯 ----------

function periodKey(d: DateStr, period: HabitPeriod): DateStr {
  return period === "day" ? d : weekStart(d);
}

function stepBack(key: DateStr, period: HabitPeriod): DateStr {
  return addDays(key, period === "day" ? -1 : -7);
}

/** a、b 所在周期之间（含两端）的周期数 */
function periodsBetween(a: DateStr, b: DateStr, period: HabitPeriod): number {
  if (b < a) return 0;
  if (period === "day") return diffDays(a, b) + 1;
  return diffDays(weekStart(a), weekStart(b)) / 7 + 1;
}

/**
 * 习惯型子目标的展示统计（遵守率、连续打卡）。不参与父目标汇总，汇总用 habitCompletion。
 *
 * - 有 endDate：窗口是 startDate 到 endDate 整个计划，应达 = 计划内周期数 × targetCount。
 * - 无 endDate：窗口是最近 30 天（周习惯取最近 5 个自然周），且不早于 startDate。
 *   当前周期还没过完，没达标时不计入应达，免得每天一早遵守率就掉。
 * - 每个周期最多算 targetCount 次，一天打十次卡不会顶掉别的天。
 * - adherence = achieved / expected；应达为 0 时是 0。
 */
export function computeHabitStats(
  goal: Pick<Goal, "targetCount" | "period" | "startDate" | "endDate">,
  logs: HabitLog[],
  today: DateStr,
): HabitStats {
  const period: HabitPeriod = goal.period ?? "day";
  const target = Math.max(1, goal.targetCount ?? 1);
  const start = goal.startDate ?? today;
  // 计划结束后，"当前"停在 endDate
  const current = goal.endDate ? minDate(today, goal.endDate) : today;
  const currentKey = periodKey(current, period);

  const counts = new Map<DateStr, number>();
  for (const l of logs) {
    if (l.date < start || l.date > current) continue;
    const k = periodKey(l.date, period);
    counts.set(k, (counts.get(k) ?? 0) + Math.max(0, l.amount ?? 1));
  }
  const capped = (k: DateStr) => Math.min(target, counts.get(k) ?? 0);

  let windowStart: DateStr;
  let windowEnd: DateStr;
  let expected: number;

  if (goal.endDate) {
    windowStart = start;
    windowEnd = goal.endDate;
    expected = periodsBetween(start, goal.endDate, period) * target;
  } else {
    const rollingStart =
      period === "day"
        ? addDays(today, -(HABIT_ROLLING_DAYS - 1))
        : addDays(weekStart(today), -28);
    windowStart = maxDate(start, rollingStart);
    windowEnd = today;
    const total = periodsBetween(windowStart, today, period);
    const cur = capped(currentKey);
    expected = total <= 0 ? 0 : (total - 1) * target + (cur >= target ? target : cur);
  }

  let achieved = 0;
  if (current >= windowStart) {
    for (let k = currentKey; k >= periodKey(windowStart, period); k = stepBack(k, period)) {
      achieved += capped(k);
    }
  }

  // 连续打卡：当前周期没达标不算断，从上一个周期往回数
  const startKey = periodKey(start, period);
  let streak = 0;
  let k = currentKey;
  if (capped(k) < target) k = stepBack(k, period);
  while (k >= startKey && capped(k) >= target) {
    streak++;
    k = stepBack(k, period);
  }

  const currentPeriodCount = today < start ? 0 : (counts.get(currentKey) ?? 0);
  return {
    achieved,
    expected,
    adherence: expected > 0 ? clamp01(achieved / expected) : 0,
    streak,
    currentPeriodCount,
    currentPeriodDone: currentPeriodCount >= target,
    windowStart,
    windowEnd,
  };
}

/**
 * 习惯的完成度，给子目标进度和父目标汇总用。无法计算时返回 null，调用方不把它计入汇总。
 *
 * 有效结束日 = endDate，没有则用父目标的 dueDate（fallbackEnd）。两者都没有时返回 null。
 * 完成度 = 各周期 min(次数, targetCount) 之和 / （startDate 到有效结束日的周期数 × targetCount），截断到 0–1。
 * 分子只算到 min(今天, 有效结束日)；分母包含还没到来的周期。
 */
export function habitCompletion(
  goal: Pick<Goal, "targetCount" | "period" | "startDate" | "endDate">,
  logs: HabitLog[],
  today: DateStr,
  fallbackEnd: DateStr | null,
): number | null {
  const effectiveEnd = goal.endDate ?? fallbackEnd;
  if (!effectiveEnd) return null;
  const period: HabitPeriod = goal.period ?? "day";
  const target = Math.max(1, goal.targetCount ?? 1);
  const start = goal.startDate ?? today;
  const periods = periodsBetween(start, effectiveEnd, period);
  if (periods <= 0) return 0;

  const countEnd = minDate(today, effectiveEnd);
  let achieved = 0;
  if (countEnd >= start) {
    const counts = new Map<DateStr, number>();
    for (const l of logs) {
      if (l.date < start || l.date > countEnd) continue;
      const k = periodKey(l.date, period);
      counts.set(k, (counts.get(k) ?? 0) + Math.max(0, l.amount ?? 1));
    }
    for (const n of counts.values()) achieved += Math.min(target, n);
  }
  return clamp01(achieved / (periods * target));
}

// ---------- 进度 ----------

export function subgoalProgress(
  goal: Goal,
  logs: HabitLog[],
  today: DateStr,
  fallbackEnd: DateStr | null = null,
): number {
  if (goal.status === "done") return 1;
  switch (goal.kind) {
    case "one_time":
      return 0;
    case "cumulative":
      return goal.targetValue ? clamp01(goal.currentValue / goal.targetValue) : 0;
    case "habit":
      // 习惯进度是完成度。没有有效结束日时不计入父目标，这里记 0。
      return habitCompletion(goal, logs, today, fallbackEnd) ?? 0;
    default:
      return clamp01(goal.manualProgress);
  }
}

/**
 * 大目标进度：未 dropped、且计入汇总的子目标按 weight 加权平均。
 * 习惯在没有 endDate、父目标也没有 dueDate 时传 includeInRollup: false，不计入。
 * 没有任何可计入的子目标时用 manualProgress（不会因此变成 100%）；done 固定为 1。
 */
export function parentProgress(
  parent: Pick<Goal, "status" | "manualProgress">,
  children: Array<Pick<GoalView, "status" | "weight" | "progress"> & { includeInRollup?: boolean }>,
): number {
  if (parent.status === "done") return 1;
  const live = children.filter((c) => c.status !== "dropped" && c.includeInRollup !== false);
  if (live.length === 0) return clamp01(parent.manualProgress);
  const totalWeight = live.reduce((s, c) => s + Math.max(0, c.weight), 0);
  if (totalWeight === 0) {
    return clamp01(live.reduce((s, c) => s + c.progress, 0) / live.length);
  }
  return clamp01(live.reduce((s, c) => s + Math.max(0, c.weight) * c.progress, 0) / totalWeight);
}

function byOrder(a: Goal, b: Goal): number {
  return a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt);
}

/**
 * 把平铺的目标列表组装成两层树，并算好进度、象限、习惯统计。
 * 习惯子目标的 progress 是完成度（endDate，否则父目标 dueDate）；habit.adherence 才是滚动窗口遵守率。
 * logsByGoal 只需要包含 habit 子目标的记录。
 */
export function buildGoalTree(
  goals: Goal[],
  logsByGoal: Map<string, HabitLog[]>,
  today: DateStr,
): GoalNode[] {
  const parents = goals.filter((g) => !g.parentId).sort(byOrder);
  const childrenOf = new Map<string, Goal[]>();
  for (const g of goals) {
    if (!g.parentId) continue;
    const list = childrenOf.get(g.parentId) ?? [];
    list.push(g);
    childrenOf.set(g.parentId, list);
  }

  return parents.map((p) => {
    const q = quadrantOf(p, today);
    const rows = (childrenOf.get(p.id) ?? []).sort(byOrder).map((c) => {
      const logs = logsByGoal.get(c.id) ?? [];
      const habit = c.kind === "habit" ? computeHabitStats(c, logs, today) : null;
      const completion = c.kind === "habit" ? habitCompletion(c, logs, today, p.dueDate) : null;
      // done 固定 100% 并计入；开放的习惯只有算得出完成度才计入。
      const includeInRollup = c.kind !== "habit" || c.status === "done" || completion !== null;
      const view: GoalView = {
        ...c,
        quadrant: q,
        progress: subgoalProgress(c, logs, today, p.dueDate),
        habit,
      };
      return { view, includeInRollup };
    });
    const children = rows.map((r) => r.view);
    return {
      ...p,
      quadrant: q,
      habit: null,
      progress: parentProgress(
        p,
        rows.map((r) => ({
          status: r.view.status,
          weight: r.view.weight,
          progress: r.view.progress,
          includeInRollup: r.includeInRollup,
        })),
      ),
      children,
    };
  });
}

// ---------- 每日任务 ----------

/**
 * 每日任务 = 进行中的 habit 子目标（今天在计划期内）
 *          + planned_date 是今天的 one_time 子目标
 *          + planned_date 已过但还没完成的 one_time（标记 overdue，免得过期就消失）
 */
export function dailyTasks(tree: GoalNode[], today: DateStr): DailyTask[] {
  const tasks: DailyTask[] = [];
  for (const p of tree) {
    if (p.status !== "active") continue;
    for (const c of p.children) {
      const base = {
        goalId: c.id,
        parentId: p.id,
        parentTitle: p.title,
        title: c.title,
        quadrant: p.quadrant,
        unit: c.unit,
        plannedDate: c.plannedDate,
      };
      if (c.kind === "habit" && c.status === "active" && c.habit) {
        const started = !c.startDate || c.startDate <= today;
        const notEnded = !c.endDate || c.endDate >= today;
        if (!started || !notEnded) continue;
        tasks.push({
          ...base,
          kind: "habit",
          period: c.period,
          targetCount: c.targetCount,
          doneCount: c.habit.currentPeriodCount,
          done: c.habit.currentPeriodDone,
          overdue: false,
        });
      } else if (c.kind === "one_time" && c.plannedDate) {
        const done = c.status === "done";
        const isToday = c.plannedDate === today;
        const overdue = c.plannedDate < today && !done && c.status === "active";
        if (!isToday && !overdue) continue;
        if (c.status === "paused" || c.status === "dropped") continue;
        tasks.push({
          ...base,
          kind: "one_time",
          period: null,
          targetCount: 1,
          doneCount: done ? 1 : 0,
          done,
          overdue,
        });
      }
    }
  }
  const qOrder: Record<Quadrant, number> = { Q1: 0, Q2: 1, Q3: 2, Q4: 3 };
  return tasks.sort(
    (a, b) => Number(a.done) - Number(b.done) || qOrder[a.quadrant] - qOrder[b.quadrant],
  );
}
