// 目标、进度调整、进度事件。
import { Hono } from "hono";
import { desc, eq, inArray } from "drizzle-orm";
import {
  adjustProgressInput,
  createGoalInput,
  goalStatus,
  updateGoalInput,
  type GoalDetail,
  type ProgressField,
  type ProgressValue,
} from "@life/shared";
import { z } from "zod";
import { type AppEnv, type Ctx, eventSourceOf, nowIso, todayOf } from "../context.ts";
import { schema } from "../db/index.ts";
import { badRequest, notFound, parseInput, queryObject, readJson } from "../http.ts";
import { findInTree, goalView, loadTree, stripChildren } from "../services/goals.ts";
import { machineNames, toEvent, toLog } from "../services/mappers.ts";
import { changeField, getGoal, revertEvent, type Actor, type GoalRow } from "../services/progress.ts";

const PROGRESS_FIELDS: ProgressField[] = ["currentValue", "manualProgress", "status", "weight"];

function idsWithChildren(ctx: Ctx, goal: GoalRow): string[] {
  if (goal.parentId) return [goal.id];
  const children = ctx.db.select({ id: schema.goals.id }).from(schema.goals).where(eq(schema.goals.parentId, goal.id)).all();
  return [goal.id, ...children.map((c) => c.id)];
}

export function goalRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const view = (id: string) => goalView(ctx.db, todayOf(ctx), id)!;
  const actorOf = (c: { get(k: "auth"): AppEnv["Variables"]["auth"] }): Actor => {
    const auth = c.get("auth");
    return { source: eventSourceOf(auth), machineId: auth.machine.id };
  };

  r.get("/goals", (c) => {
    const q = parseInput(z.object({ status: goalStatus.optional() }), queryObject(c));
    const tree = loadTree(ctx.db, todayOf(ctx));
    return c.json(q.status ? tree.filter((g) => g.status === q.status) : tree);
  });

  r.post("/goals", async (c) => {
    const input = parseInput(createGoalInput, await readJson(c));
    const today = todayOf(ctx);
    const ts = nowIso(ctx);
    let parentId: string | null = null;
    if (input.parentId) {
      const parent = getGoal(ctx.db, input.parentId);
      if (!parent) throw badRequest("父目标不存在");
      if (parent.parentId) throw badRequest("目标最多两层：细分目标下面不能再建子目标");
      parentId = parent.id;
    }
    const kind = parentId ? (input.kind ?? null) : null;
    const row: GoalRow = {
      id: crypto.randomUUID(),
      parentId,
      title: input.title,
      description: input.description ?? "",
      status: input.status ?? "active",
      important: input.important ?? false,
      urgent: input.urgent ?? false,
      dueDate: input.dueDate ?? null,
      manualProgress: input.manualProgress ?? 0,
      kind,
      weight: input.weight ?? 1,
      targetValue: input.targetValue ?? null,
      currentValue: input.currentValue ?? 0,
      unit: input.unit ?? null,
      targetCount: input.targetCount ?? null,
      period: input.period ?? null,
      startDate: input.startDate ?? (kind === "habit" ? today : null),
      endDate: input.endDate ?? null,
      plannedDate: input.plannedDate ?? null,
      sortOrder: input.sortOrder ?? 0,
      createdMachineId: c.get("auth").machine.id,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(schema.goals).values(row).run();
    return c.json(view(row.id), 201);
  });

  r.get("/goals/:id", (c) => {
    const goal = getGoal(ctx.db, c.req.param("id"));
    if (!goal) throw notFound("目标");
    const found = findInTree(loadTree(ctx.db, todayOf(ctx)), goal.id)!;
    const ids = idsWithChildren(ctx, goal);
    const names = machineNames(ctx.db);
    const logs = ctx.db
      .select()
      .from(schema.logEntries)
      .where(inArray(schema.logEntries.goalId, ids))
      .orderBy(desc(schema.logEntries.date), desc(schema.logEntries.createdAt))
      .limit(200)
      .all();
    const events = ctx.db
      .select()
      .from(schema.progressEvents)
      .where(inArray(schema.progressEvents.goalId, ids))
      .orderBy(desc(schema.progressEvents.createdAt))
      .all();
    const detail: GoalDetail = {
      goal: found.view,
      parent: found.parent ? stripChildren(found.parent) : null,
      children: found.node ? found.node.children : [],
      logs: logs.map((l) => toLog(l, names)),
      events: events.map((e) => toEvent(e, names)),
    };
    return c.json(detail);
  });

  r.patch("/goals/:id", async (c) => {
    const input = parseInput(updateGoalInput, await readJson(c));
    const goal = getGoal(ctx.db, c.req.param("id"));
    if (!goal) throw notFound("目标");
    const { reason, ...fields } = input;
    const actor = actorOf(c);
    ctx.db.transaction((tx) => {
      const plain: Record<string, unknown> = {};
      const progress: Array<[ProgressField, ProgressValue]> = [];
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined) continue;
        if ((PROGRESS_FIELDS as string[]).includes(k)) {
          if (goal[k as ProgressField] !== v) progress.push([k as ProgressField, v as ProgressValue]);
        } else {
          plain[k] = v;
        }
      }
      // 大目标不存 kind
      if (!goal.parentId && "kind" in plain) delete plain.kind;
      if (Object.keys(plain).length) {
        tx.update(schema.goals).set({ ...plain, updatedAt: nowIso(ctx) }).where(eq(schema.goals.id, goal.id)).run();
      }
      for (const [field, value] of progress) {
        changeField(tx, ctx, getGoal(tx, goal.id)!, field, value, reason ?? "手动修改", actor);
      }
    });
    return c.json(view(goal.id));
  });

  r.delete("/goals/:id", (c) => {
    const goal = getGoal(ctx.db, c.req.param("id"));
    if (!goal) throw notFound("目标");
    // 外键 ON DELETE CASCADE 连同子目标和进度事件一起删；记录的 goal_id 置空
    ctx.db.delete(schema.goals).where(eq(schema.goals.id, goal.id)).run();
    return c.json({ ok: true });
  });

  r.post("/goals/:id/adjust", async (c) => {
    const input = parseInput(adjustProgressInput, await readJson(c));
    const goal = getGoal(ctx.db, c.req.param("id"));
    if (!goal) throw notFound("目标");
    let value: ProgressValue;
    if (input.delta !== undefined) {
      if (input.field !== "currentValue") throw badRequest("delta 只能用于 currentValue");
      value = goal.currentValue + input.delta;
    } else if (input.field === "status") {
      const s = goalStatus.safeParse(input.value);
      if (!s.success) throw badRequest("status 的 value 应为 active/paused/done/dropped");
      value = s.data;
    } else {
      if (typeof input.value !== "number") throw badRequest(`${input.field} 的 value 应为数字`);
      if (input.field === "manualProgress" && (input.value < 0 || input.value > 1)) throw badRequest("manualProgress 应在 0-1 之间");
      if (input.field === "weight" && (input.value < 0 || input.value > 1000)) throw badRequest("weight 应在 0-1000 之间");
      value = input.value;
    }
    if (input.logEntryId) {
      const log = ctx.db.select({ id: schema.logEntries.id }).from(schema.logEntries).where(eq(schema.logEntries.id, input.logEntryId)).get();
      if (!log) throw badRequest("logEntryId 对应的记录不存在");
    }
    const event = ctx.db.transaction((tx) =>
      changeField(tx, ctx, goal, input.field, value, input.reason, actorOf(c), input.logEntryId ?? null),
    );
    return c.json({ goal: view(goal.id), event: toEvent(event, machineNames(ctx.db)) });
  });

  r.get("/goals/:id/progress-events", (c) => {
    const goal = getGoal(ctx.db, c.req.param("id"));
    if (!goal) throw notFound("目标");
    const names = machineNames(ctx.db);
    const rows = ctx.db
      .select()
      .from(schema.progressEvents)
      .where(inArray(schema.progressEvents.goalId, idsWithChildren(ctx, goal)))
      .orderBy(desc(schema.progressEvents.createdAt))
      .all();
    return c.json(rows.map((e) => toEvent(e, names)));
  });

  r.post("/progress-events/:id/revert", (c) => {
    const ev = ctx.db.select().from(schema.progressEvents).where(eq(schema.progressEvents.id, c.req.param("id"))).get();
    if (!ev) throw notFound("进度事件");
    ctx.db.transaction((tx) => revertEvent(tx, ctx, ev));
    const fresh = ctx.db.select().from(schema.progressEvents).where(eq(schema.progressEvents.id, ev.id)).get()!;
    return c.json({ goal: view(ev.goalId), event: toEvent(fresh, machineNames(ctx.db)) });
  });

  return r;
}
