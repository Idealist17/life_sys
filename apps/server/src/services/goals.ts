// 目标树：从数据库读出平铺目标和习惯记录，交给 @life/shared 计算。
import { inArray } from "drizzle-orm";
import { buildGoalTree, type GoalNode, type GoalView, type HabitLog } from "@life/shared";
import { schema } from "../db/index.ts";
import type { DbOrTx } from "./progress.ts";

export function loadTree(db: DbOrTx, today: string): GoalNode[] {
  const all = db.select().from(schema.goals).all();
  const habitIds = all.filter((g) => g.parentId && g.kind === "habit").map((g) => g.id);
  const logsByGoal = new Map<string, HabitLog[]>();
  if (habitIds.length) {
    const t = schema.logEntries;
    const rows = db
      .select({ goalId: t.goalId, date: t.date, amount: t.amount })
      .from(t)
      .where(inArray(t.goalId, habitIds))
      .all();
    for (const r of rows) {
      const list = logsByGoal.get(r.goalId!) ?? [];
      list.push({ date: r.date, amount: r.amount });
      logsByGoal.set(r.goalId!, list);
    }
  }
  return buildGoalTree(all, logsByGoal, today);
}

/** 去掉 children，得到单个 GoalView */
export function stripChildren(n: GoalNode | GoalView): GoalView {
  const { children: _c, ...view } = n as GoalNode;
  return view;
}

export function findInTree(tree: GoalNode[], id: string): { view: GoalView; parent: GoalNode | null; node: GoalNode | null } | null {
  for (const p of tree) {
    if (p.id === id) return { view: stripChildren(p), parent: null, node: p };
    const c = p.children.find((x) => x.id === id);
    if (c) return { view: c, parent: p, node: null };
  }
  return null;
}

export function goalView(db: DbOrTx, today: string, id: string): GoalView | null {
  return findInTree(loadTree(db, today), id)?.view ?? null;
}
