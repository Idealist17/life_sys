// 每日记录。创建时先应用用户给的数量，再后台粗分析。
import { Hono } from "hono";
import { and, desc, eq, gte, inArray, lte, or, type SQL } from "drizzle-orm";
import { createLogInput, listLogsQuery, updateLogInput, type RefInput, type Ref } from "@life/shared";
import { type AppEnv, type Ctx, entrySourceOf, eventSourceOf, nowIso, todayOf } from "../context.ts";
import { schema } from "../db/index.ts";
import { badRequest, notFound, parseInput, queryObject, readJson } from "../http.ts";
import { analyzeLog, analyzerOf } from "../services/analysis.ts";
import { machineNames, toLog } from "../services/mappers.ts";
import { applyLogEffect, getGoal, revertLogEffects, type LogRow } from "../services/progress.ts";

const logs = schema.logEntries;

/** refs 里没写 machine 的，补成调用方的机器名 */
export function fillRefs(refs: RefInput[] | undefined, machineName: string): Ref[] {
  return (refs ?? []).map((r) => ({ ...r, machine: r.machine ?? machineName }));
}

export function logRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const out = (id: string) => toLog(ctx.db.select().from(logs).where(eq(logs.id, id)).get()!, machineNames(ctx.db));

  r.get("/logs", (c) => {
    const q = parseInput(listLogsQuery, queryObject(c));
    const conds: Array<SQL | undefined> = [];
    if (q.date) conds.push(eq(logs.date, q.date));
    if (q.from) conds.push(gte(logs.date, q.from));
    if (q.to) conds.push(lte(logs.date, q.to));
    if (q.analysisStatus) conds.push(eq(logs.analysisStatus, q.analysisStatus));
    if (q.goalId) {
      // 大目标连同子目标的记录
      const children = ctx.db.select({ id: schema.goals.id }).from(schema.goals).where(eq(schema.goals.parentId, q.goalId)).all();
      conds.push(or(eq(logs.goalId, q.goalId), children.length ? inArray(logs.goalId, children.map((x) => x.id)) : undefined));
    }
    const names = machineNames(ctx.db);
    const rows = ctx.db
      .select()
      .from(logs)
      .where(and(...conds))
      .orderBy(desc(logs.date), desc(logs.createdAt))
      .limit(q.limit ?? 100)
      .all();
    return c.json(rows.map((l) => toLog(l, names)));
  });

  r.post("/logs", async (c) => {
    const input = parseInput(createLogInput, await readJson(c));
    const auth = c.get("auth");
    if (input.clientId) {
      const existing = ctx.db.select().from(logs).where(eq(logs.clientId, input.clientId)).get();
      if (existing) return c.json(toLog(existing, machineNames(ctx.db)), 200);
    }
    if (input.goalId && !getGoal(ctx.db, input.goalId)) throw badRequest("goalId 对应的目标不存在");
    const analyze = input.analyze !== false && analyzerOf(ctx) !== null;
    const ts = nowIso(ctx);
    const row: LogRow = {
      id: crypto.randomUUID(),
      date: input.date ?? todayOf(ctx),
      goalId: input.goalId ?? null,
      content: input.content,
      amount: input.amount ?? null,
      minutes: input.minutes ?? null,
      source: entrySourceOf(auth),
      machineId: auth.machine.id,
      refs: fillRefs(input.refs, auth.machine.name),
      clientId: input.clientId ?? null,
      analysisStatus: analyze ? "pending" : "skipped",
      analysis: null,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.transaction((tx) => {
      tx.insert(logs).values(row).run();
      applyLogEffect(tx, ctx, row, { source: eventSourceOf(auth), machineId: auth.machine.id });
    });
    const res = c.json(out(row.id), 201);
    if (analyze) ctx.background.run(() => analyzeLog(ctx, row.id));
    return res;
  });

  r.patch("/logs/:id", async (c) => {
    const input = parseInput(updateLogInput, await readJson(c));
    const auth = c.get("auth");
    const log = ctx.db.select().from(logs).where(eq(logs.id, c.req.param("id"))).get();
    if (!log) throw notFound("记录");
    if (input.goalId && !getGoal(ctx.db, input.goalId)) throw badRequest("goalId 对应的目标不存在");

    const next: LogRow = {
      ...log,
      date: input.date ?? log.date,
      goalId: input.goalId !== undefined ? input.goalId : log.goalId,
      content: input.content ?? log.content,
      amount: input.amount !== undefined ? input.amount : log.amount,
      minutes: input.minutes !== undefined ? input.minutes : log.minutes,
      refs: input.refs ? fillRefs(input.refs, auth.machine.name) : log.refs,
      analysisStatus: input.analysisStatus ?? (input.analysis ? "done" : log.analysisStatus),
      analysis: input.analysis ?? log.analysis,
      updatedAt: nowIso(ctx),
    };
    // 关联目标变了，或累积型的数量变了：撤销旧影响，按新值重新应用
    const goal = next.goalId ? getGoal(ctx.db, next.goalId) : undefined;
    const effectChanged =
      next.goalId !== log.goalId || (goal?.kind === "cumulative" && next.amount !== log.amount);
    ctx.db.transaction((tx) => {
      const { id: _id, createdAt: _c, ...patch } = next;
      tx.update(logs).set(patch).where(eq(logs.id, log.id)).run();
      if (effectChanged) {
        revertLogEffects(tx, ctx, log.id);
        applyLogEffect(tx, ctx, next, { source: eventSourceOf(auth), machineId: auth.machine.id });
      }
    });
    return c.json(out(log.id));
  });

  r.delete("/logs/:id", (c) => {
    const log = ctx.db.select().from(logs).where(eq(logs.id, c.req.param("id"))).get();
    if (!log) throw notFound("记录");
    ctx.db.transaction((tx) => {
      revertLogEffects(tx, ctx, log.id);
      tx.delete(logs).where(eq(logs.id, log.id)).run();
    });
    return c.json({ ok: true });
  });

  return r;
}
