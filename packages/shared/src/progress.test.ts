import { describe, expect, test } from "bun:test";
import { addDays, dayOf, diffDays, isDateStr, weekStart } from "./date.ts";
import {
  buildGoalTree,
  computeHabitStats,
  dailyTasks,
  habitCompletion,
  parentProgress,
  quadrantFlags,
  quadrantOf,
  subgoalProgress,
  type HabitLog,
} from "./progress.ts";
import { createGoalInput, type Goal } from "./schemas.ts";

const TODAY = "2026-10-26"; // 周一

function goal(over: Partial<Goal> = {}): Goal {
  return {
    id: over.id ?? crypto.randomUUID(),
    parentId: null,
    title: "g",
    description: "",
    status: "active",
    important: false,
    urgent: false,
    dueDate: null,
    manualProgress: 0,
    kind: null,
    weight: 1,
    targetValue: null,
    currentValue: 0,
    unit: null,
    targetCount: null,
    period: null,
    startDate: null,
    endDate: null,
    plannedDate: null,
    sortOrder: 0,
    createdMachineId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

const days = (from: string, n: number, amount: number | null = null): HabitLog[] =>
  Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), amount }));

describe("date", () => {
  test("dayOf 按时区和分界小时", () => {
    // 2026-10-26 17:30 UTC = 上海 10-27 01:30
    const t = new Date("2026-10-26T17:30:00Z");
    expect(dayOf(t, { timeZone: "Asia/Shanghai", dayStartHour: 0 })).toBe("2026-10-27");
    expect(dayOf(t, { timeZone: "Asia/Shanghai", dayStartHour: 4 })).toBe("2026-10-26");
    expect(dayOf(t, { timeZone: "UTC", dayStartHour: 0 })).toBe("2026-10-26");
  });
  test("加减与周一", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(diffDays("2026-10-01", "2026-10-26")).toBe(25);
    expect(weekStart("2026-11-01")).toBe("2026-10-26"); // 周日 → 周一
    expect(weekStart("2026-10-26")).toBe("2026-10-26");
    expect(isDateStr("2026-02-30")).toBe(false);
  });
});

describe("子目标进度", () => {
  test("one_time", () => {
    expect(subgoalProgress(goal({ kind: "one_time" }), [], TODAY)).toBe(0);
    expect(subgoalProgress(goal({ kind: "one_time", status: "done" }), [], TODAY)).toBe(1);
  });

  test("cumulative 截断到 0-1", () => {
    const g = (v: number) => goal({ kind: "cumulative", targetValue: 100, currentValue: v });
    expect(subgoalProgress(g(25), [], TODAY)).toBe(0.25);
    expect(subgoalProgress(g(150), [], TODAY)).toBe(1);
    expect(subgoalProgress(g(-5), [], TODAY)).toBe(0);
  });

  test("habit 有 endDate：按整个计划算", () => {
    const g = goal({
      kind: "habit",
      period: "day",
      targetCount: 1,
      startDate: "2026-10-01",
      endDate: "2026-10-30", // 30 天
    });
    const s = computeHabitStats(g, days("2026-10-01", 15), TODAY);
    expect(s.expected).toBe(30);
    expect(s.achieved).toBe(15);
    expect(s.adherence).toBe(0.5);
    expect(subgoalProgress(g, days("2026-10-01", 15), TODAY)).toBe(0.5);
  });

  test("habit 无 endDate：最近 30 天，今天没打卡不扣分", () => {
    const g = goal({ kind: "habit", period: "day", targetCount: 1, startDate: "2026-01-01" });
    // 最近 30 天窗口 09-27 ~ 10-26，打卡了 09-27 ~ 10-25 共 29 天
    const logs = days("2026-09-27", 29);
    const s = computeHabitStats(g, logs, TODAY);
    expect(s.windowStart).toBe("2026-09-27");
    expect(s.expected).toBe(29);
    expect(s.achieved).toBe(29);
    expect(s.adherence).toBe(1);
    expect(s.streak).toBe(29);
    expect(s.currentPeriodDone).toBe(false);
    // 今天也打卡后
    const s2 = computeHabitStats(g, [...logs, { date: TODAY, amount: null }], TODAY);
    expect(s2.expected).toBe(30);
    expect(s2.adherence).toBe(1);
    expect(s2.streak).toBe(30);
  });

  test("habit 窗口不早于 startDate", () => {
    const g = goal({ kind: "habit", period: "day", targetCount: 1, startDate: "2026-10-22" });
    const s = computeHabitStats(g, days("2026-10-15", 12), TODAY); // 10-15 ~ 10-26
    expect(s.windowStart).toBe("2026-10-22");
    expect(s.expected).toBe(5);
    expect(s.achieved).toBe(5);
    expect(s.adherence).toBe(1);
    // 开始日之前的记录不算连续
    expect(s.streak).toBe(5);
  });

  test("habit 每个周期最多算 targetCount 次", () => {
    const g = goal({ kind: "habit", period: "day", targetCount: 2, startDate: "2026-10-24" });
    const logs: HabitLog[] = [
      { date: "2026-10-24", amount: 5 },
      { date: "2026-10-25", amount: 1 },
    ];
    const s = computeHabitStats(g, logs, TODAY);
    // 24: 2/2, 25: 1/2, 26（今天，未打卡）不计
    expect(s.expected).toBe(4);
    expect(s.achieved).toBe(3);
    expect(s.adherence).toBe(3 / 4);
    expect(s.streak).toBe(0);
  });

  test("habit 周习惯与连续周数", () => {
    const g = goal({ kind: "habit", period: "week", targetCount: 3, startDate: "2026-09-01" });
    // 10-12 那周 3 次，10-19 那周 3 次，本周（10-26）1 次
    const logs: HabitLog[] = [
      ...days("2026-10-12", 3),
      ...days("2026-10-19", 3),
      { date: "2026-10-26", amount: 1 },
    ];
    const s = computeHabitStats(g, logs, TODAY);
    expect(s.streak).toBe(2);
    expect(s.currentPeriodCount).toBe(1);
    expect(s.currentPeriodDone).toBe(false);
    // 最近 5 周：09-28、10-05、10-12、10-19 完整 4 周 ×3 + 本周已做 1
    expect(s.windowStart).toBe("2026-09-28");
    expect(s.expected).toBe(13);
    expect(s.achieved).toBe(7);
    expect(s.adherence).toBe(7 / 13);
  });

  test("habit 未开始", () => {
    const g = goal({ kind: "habit", period: "day", targetCount: 1, startDate: "2026-11-01" });
    const s = computeHabitStats(g, [], TODAY);
    expect(s.expected).toBe(0);
    expect(s.adherence).toBe(0);
    expect(subgoalProgress(g, [], TODAY)).toBe(0);
  });

  test("done 状态的任何子目标都算 100%", () => {
    const g = goal({ kind: "cumulative", targetValue: 10, currentValue: 1, status: "done" });
    expect(subgoalProgress(g, [], TODAY)).toBe(1);
  });
});

describe("大目标进度", () => {
  test("加权平均", () => {
    const p = parentProgress({ status: "active", manualProgress: 0 }, [
      { status: "active", weight: 3, progress: 1 },
      { status: "active", weight: 1, progress: 0 },
    ]);
    expect(p).toBe(0.75);
  });

  test("排除 dropped", () => {
    const p = parentProgress({ status: "active", manualProgress: 0 }, [
      { status: "active", weight: 1, progress: 0.5 },
      { status: "dropped", weight: 10, progress: 0 },
    ]);
    expect(p).toBe(0.5);
  });

  test("没有子目标用 manualProgress；done 固定 100%", () => {
    expect(parentProgress({ status: "active", manualProgress: 0.4 }, [])).toBe(0.4);
    expect(
      parentProgress({ status: "done", manualProgress: 0 }, [
        { status: "active", weight: 1, progress: 0 },
      ]),
    ).toBe(1);
  });

  test("权重全为 0 时退化为简单平均", () => {
    const p = parentProgress({ status: "active", manualProgress: 0 }, [
      { status: "active", weight: 0, progress: 1 },
      { status: "active", weight: 0, progress: 0 },
    ]);
    expect(p).toBe(0.5);
  });
});

describe("象限", () => {
  test("四个象限", () => {
    expect(quadrantOf({ important: true, urgent: true, dueDate: null }, TODAY)).toBe("Q1");
    expect(quadrantOf({ important: true, urgent: false, dueDate: null }, TODAY)).toBe("Q2");
    expect(quadrantOf({ important: false, urgent: true, dueDate: null }, TODAY)).toBe("Q3");
    expect(quadrantOf({ important: false, urgent: false, dueDate: null }, TODAY)).toBe("Q4");
  });

  test("截止日期 7 天内算紧急，含已过期", () => {
    const q = (dueDate: string) => quadrantOf({ important: true, urgent: false, dueDate }, TODAY);
    expect(q("2026-11-02")).toBe("Q1"); // 正好 7 天
    expect(q("2026-11-03")).toBe("Q2"); // 8 天
    expect(q("2026-10-20")).toBe("Q1"); // 过期
  });

  test("quadrantFlags 与 quadrantOf 互逆", () => {
    for (const q of ["Q1", "Q2", "Q3", "Q4"] as const) {
      expect(quadrantOf({ ...quadrantFlags(q), dueDate: null }, TODAY)).toBe(q);
    }
  });
});

describe("目标树与每日任务", () => {
  const parent = goal({ id: "p", title: "健身", important: true, urgent: true });
  const habit = goal({
    id: "h",
    parentId: "p",
    kind: "habit",
    period: "day",
    targetCount: 1,
    startDate: "2026-10-20",
    endDate: TODAY, // 计划内全部打完，完成度才是 1
    weight: 1,
  });
  const once = goal({ id: "o", parentId: "p", kind: "one_time", plannedDate: TODAY });
  const late = goal({ id: "l", parentId: "p", kind: "one_time", plannedDate: "2026-10-20" });
  const future = goal({ id: "f", parentId: "p", kind: "one_time", plannedDate: "2026-10-30" });
  const dropped = goal({ id: "d", parentId: "p", kind: "one_time", status: "dropped", weight: 5 });

  const logs = new Map<string, HabitLog[]>([["h", days("2026-10-20", 7)]]);
  const tree = buildGoalTree([parent, habit, once, late, future, dropped], logs, TODAY);

  test("子目标继承象限，进度汇总", () => {
    expect(tree).toHaveLength(1);
    const p = tree[0]!;
    expect(p.children.every((c) => c.quadrant === "Q1")).toBe(true);
    expect(p.children.find((c) => c.id === "h")!.progress).toBe(1);
    // h=1, o=0, l=0, f=0（d 被排除）→ 0.25
    expect(p.progress).toBe(0.25);
  });

  test("每日任务包含习惯、今天的、过期未完成的一次性任务", () => {
    const ids = dailyTasks(tree, TODAY).map((t) => t.goalId);
    expect(ids.sort()).toEqual(["h", "l", "o"]);
    const l = dailyTasks(tree, TODAY).find((t) => t.goalId === "l")!;
    expect(l.overdue).toBe(true);
    const h = dailyTasks(tree, TODAY).find((t) => t.goalId === "h")!;
    expect(h.done).toBe(true);
  });
});

describe("习惯完成度与父目标汇总", () => {
  const today = "2026-10-28";
  const due = "2027-03-31";
  const logs: HabitLog[] = [{ date: "2026-10-27", amount: 1 }];

  function weeklyHabit(over: Partial<Goal> = {}): Goal {
    return goal({
      id: "review",
      parentId: "offer",
      title: "技术复习",
      kind: "habit",
      period: "week",
      targetCount: 5,
      startDate: "2026-10-27",
      weight: 2,
      ...over,
    });
  }

  test("无 endDate：一次打卡的完成度是 1/115，遵守率仍是滚动窗口的 100%", () => {
    const g = weeklyHabit();
    const weeks = diffDays(weekStart("2026-10-27"), weekStart(due)) / 7 + 1;
    expect(weeks).toBe(23);
    const stats = computeHabitStats(g, logs, today);
    expect(stats.adherence).toBe(1);
    expect(habitCompletion(g, logs, today, due)).toBe(1 / (weeks * 5));
    expect(subgoalProgress(g, logs, today, due)).toBe(1 / 115);
    // 没有父目标截止日期时完成度为 0，不把遵守率当成进度
    expect(habitCompletion(g, logs, today, null)).toBeNull();
    expect(subgoalProgress(g, logs, today)).toBe(0);

    const parent = goal({ id: "offer", dueDate: due, manualProgress: 0 });
    const filler = goal({
      id: "rest",
      parentId: "offer",
      kind: "one_time",
      weight: 8,
    });
    const tree = buildGoalTree([parent, g, filler], new Map([["review", logs]]), today);
    const child = tree[0]!.children.find((c) => c.id === "review")!;
    expect(child.progress).toBeCloseTo(1 / 115, 12);
    expect(child.habit!.adherence).toBe(1);
    // 权重 2/10
    expect(tree[0]!.progress).toBeCloseTo((2 / 10) * (1 / 115), 12);
    expect(tree[0]!.progress).toBeCloseTo(0.00174, 5);
  });

  test("8 个细分目标、总权重 10：一次打卡后父目标低于 1%", () => {
    const parent = goal({ id: "offer", dueDate: due, manualProgress: 0 });
    const habit = weeklyHabit();
    const others = [2, 1, 1, 1, 1, 1, 1].map((weight, i) =>
      goal({ id: `o${i}`, parentId: "offer", kind: "one_time", weight, sortOrder: i + 1 }),
    );
    expect(others.reduce((s, g) => s + g.weight, habit.weight)).toBe(10);
    expect(others.length + 1).toBe(8);
    const tree = buildGoalTree(
      [parent, habit, ...others],
      new Map([["review", logs]]),
      today,
    );
    expect(tree[0]!.progress).toBeCloseTo((2 / 10) * (1 / 115), 12);
    expect(tree[0]!.progress).toBeLessThan(0.01);
  });

  test("父目标没有截止日期：一次打卡不会变成 100%，退回 manualProgress", () => {
    const habit = weeklyHabit({ parentId: "body", weight: 1 });
    const logsByGoal = new Map<string, HabitLog[]>([["review", logs]]);
    const withManual = buildGoalTree(
      [goal({ id: "body", manualProgress: 0.35 }), habit],
      logsByGoal,
      today,
    );
    expect(withManual[0]!.children[0]!.habit!.adherence).toBe(1);
    expect(withManual[0]!.children[0]!.progress).toBe(0);
    expect(withManual[0]!.progress).toBe(0.35);

    const zero = buildGoalTree(
      [goal({ id: "body", manualProgress: 0 }), { ...habit }],
      logsByGoal,
      today,
    );
    expect(zero[0]!.progress).toBe(0);
  });

  test("全部不计入时 parentProgress 退回 manualProgress", () => {
    expect(
      parentProgress({ status: "active", manualProgress: 0.35 }, [
        { status: "active", weight: 2, progress: 1, includeInRollup: false },
      ]),
    ).toBe(0.35);
    expect(
      parentProgress({ status: "active", manualProgress: 0 }, [
        { status: "active", weight: 1, progress: 1, includeInRollup: false },
      ]),
    ).toBe(0);
  });

  test("有 endDate 的习惯仍按整个计划算完成度", () => {
    const g = goal({
      kind: "habit",
      period: "day",
      targetCount: 1,
      startDate: "2026-10-01",
      endDate: "2026-10-30",
    });
    const checkins = days("2026-10-01", 15);
    expect(habitCompletion(g, checkins, TODAY, "2030-01-01")).toBe(0.5);
    expect(subgoalProgress(g, checkins, TODAY, "2030-01-01")).toBe(0.5);
  });

  test("完成度每个周期最多算 targetCount", () => {
    const g = goal({
      kind: "habit",
      period: "week",
      targetCount: 5,
      startDate: "2026-10-26",
      endDate: "2026-11-08",
    });
    const weeks = diffDays(weekStart(g.startDate!), weekStart(g.endDate!)) / 7 + 1;
    expect(weeks).toBe(2);
    const crowded: HabitLog[] = Array.from({ length: 10 }, () => ({ date: "2026-10-26", amount: 1 }));
    expect(habitCompletion(g, crowded, "2026-10-28", null)).toBe(5 / (weeks * 5));
  });

  test("已完成的开放习惯仍按 100% 计入父目标", () => {
    const parent = goal({ id: "p", manualProgress: 0 });
    const habit = goal({
      id: "h",
      parentId: "p",
      kind: "habit",
      status: "done",
      period: "day",
      targetCount: 1,
      startDate: "2026-10-01",
      weight: 1,
    });
    const tree = buildGoalTree([parent, habit], new Map(), TODAY);
    expect(tree[0]!.children[0]!.progress).toBe(1);
    expect(tree[0]!.progress).toBe(1);
  });
});

describe("schema", () => {
  test("细分目标必须带 kind 和对应字段", () => {
    expect(createGoalInput.safeParse({ title: "大目标" }).success).toBe(true);
    expect(createGoalInput.safeParse({ title: "x", parentId: "p" }).success).toBe(false);
    expect(
      createGoalInput.safeParse({ title: "x", parentId: "p", kind: "cumulative" }).success,
    ).toBe(false);
    expect(
      createGoalInput.safeParse({ title: "x", parentId: "p", kind: "habit", targetCount: 1, period: "day" })
        .success,
    ).toBe(true);
  });
});
