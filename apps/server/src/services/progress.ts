// 进度变更：每次改动都写 progress_events，可撤销。进度计算本身在 @life/shared。
import { and, desc, eq, isNull } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type { EventSource, GoalStatus, ProgressField, ProgressValue } from "@life/shared";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { HttpError, notFound } from "../http.ts";

export type DbOrTx = BaseSQLiteDatabase<"sync", void, typeof schema>;
export type GoalRow = typeof schema.goals.$inferSelect;
export type LogRow = typeof schema.logEntries.$inferSelect;
export type EventRow = typeof schema.progressEvents.$inferSelect;

export interface Actor {
  source: EventSource;
  machineId: string | null;
}

const goals = schema.goals;
const events = schema.progressEvents;

export function getGoal(db: DbOrTx, id: string): GoalRow | undefined {
  return db.select().from(goals).where(eq(goals.id, id)).get();
}

export function truncate(s: string, n = 40): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n)}…` : flat;
}

function setField(db: DbOrTx, goalId: string, field: ProgressField, value: ProgressValue, ts: string) {
  const patch =
    field === "status"
      ? { status: value as GoalStatus }
      : field === "currentValue"
        ? { currentValue: Number(value) }
        : field === "manualProgress"
          ? { manualProgress: Number(value) }
          : { weight: Number(value) };
  db.update(goals).set({ ...patch, updatedAt: ts }).where(eq(goals.id, goalId)).run();
}

/** 改一个进度字段并写事件，返回事件 */
export function changeField(
  db: DbOrTx,
  ctx: Ctx,
  goal: GoalRow,
  field: ProgressField,
  value: ProgressValue,
  reason: string,
  actor: Actor,
  logEntryId: string | null = null,
): EventRow {
  const ts = ctx.now().toISOString();
  const before = goal[field] as ProgressValue;
  setField(db, goal.id, field, value, ts);
  const row: EventRow = {
    id: crypto.randomUUID(),
    goalId: goal.id,
    field,
    before,
    after: value,
    reason,
    source: actor.source,
    machineId: actor.machineId,
    logEntryId,
    revertedAt: null,
    createdAt: ts,
    updatedAt: ts,
  };
  db.insert(events).values(row).run();
  return row;
}

/**
 * 记录带来的进度变化：累积型加 amount，一次性标记完成；习惯型的进度由记录直接算出，不写事件。
 */
export function applyLogEffect(db: DbOrTx, ctx: Ctx, log: LogRow, actor: Actor): EventRow[] {
  if (!log.goalId) return [];
  const goal = getGoal(db, log.goalId);
  if (!goal) return [];
  const reason = `记录：${truncate(log.content)}`;
  if (goal.kind === "cumulative" && log.amount) {
    return [changeField(db, ctx, goal, "currentValue", goal.currentValue + log.amount, reason, actor, log.id)];
  }
  if (goal.kind === "one_time" && goal.status !== "done") {
    return [changeField(db, ctx, goal, "status", "done", reason, actor, log.id)];
  }
  return [];
}

/**
 * 撤销事件。currentValue 按差值反向调整（不覆盖之后的其他改动），其他字段恢复成 before。
 */
export function revertEvent(db: DbOrTx, ctx: Ctx, ev: EventRow): GoalRow {
  if (ev.revertedAt) throw new HttpError(409, "该进度变更已经撤销过");
  const goal = getGoal(db, ev.goalId);
  if (!goal) throw notFound("目标");
  const ts = ctx.now().toISOString();
  if (ev.field === "currentValue") {
    const delta = Number(ev.after ?? 0) - Number(ev.before ?? 0);
    setField(db, goal.id, "currentValue", goal.currentValue - delta, ts);
  } else {
    setField(db, goal.id, ev.field, ev.before, ts);
  }
  db.update(events).set({ revertedAt: ts, updatedAt: ts }).where(eq(events.id, ev.id)).run();
  return getGoal(db, goal.id)!;
}

/** 撤销某条记录带来的全部未撤销事件（新的先撤） */
export function revertLogEffects(db: DbOrTx, ctx: Ctx, logId: string) {
  const list = db
    .select()
    .from(events)
    .where(and(eq(events.logEntryId, logId), isNull(events.revertedAt)))
    .orderBy(desc(events.createdAt))
    .all();
  for (const ev of list) revertEvent(db, ctx, ev);
}
