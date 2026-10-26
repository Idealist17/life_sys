// 决策、观点、多模型咨询。
import { Hono } from "hono";
import { asc, desc, eq } from "drizzle-orm";
import {
  consultInput,
  createDecisionInput,
  listDecisionsQuery,
  opinionInput,
  updateDecisionInput,
  type DecisionDetail,
} from "@life/shared";
import { type AppEnv, type Ctx, nowIso } from "../context.ts";
import { schema } from "../db/index.ts";
import { badRequest, notFound, parseInput, queryObject, readJson } from "../http.ts";
import { consult } from "../services/consult.ts";
import { machineNames, toDecision, toOpinion } from "../services/mappers.ts";

const t = schema.decisions;
const ops = schema.decisionOpinions;

export function decisionRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const getRow = (id: string) => ctx.db.select().from(t).where(eq(t.id, id)).get();
  const out = (id: string) => toDecision(getRow(id)!, machineNames(ctx.db));

  r.get("/decisions", (c) => {
    const q = parseInput(listDecisionsQuery, queryObject(c));
    const names = machineNames(ctx.db);
    const rows = ctx.db
      .select()
      .from(t)
      .where(q.status ? eq(t.status, q.status) : undefined)
      .orderBy(desc(t.createdAt))
      .limit(q.limit ?? 100)
      .all();
    return c.json(rows.map((d) => toDecision(d, names)));
  });

  r.post("/decisions", async (c) => {
    const input = parseInput(createDecisionInput, await readJson(c));
    if (input.clientId) {
      const existing = ctx.db.select().from(t).where(eq(t.clientId, input.clientId)).get();
      if (existing) return c.json(out(existing.id), 200);
    }
    const ts = nowIso(ctx);
    const id = crypto.randomUUID();
    ctx.db
      .insert(t)
      .values({
        id,
        title: input.title,
        context: input.context ?? "",
        options: input.options ?? [],
        status: "open",
        chosen: null,
        rationale: null,
        decidedAt: null,
        reviewAt: input.reviewAt ?? null,
        outcome: null,
        goalIds: input.goalIds ?? [],
        machineId: c.get("auth").machine.id,
        clientId: input.clientId ?? null,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    return c.json(out(id), 201);
  });

  r.get("/decisions/:id", (c) => {
    const row = getRow(c.req.param("id"));
    if (!row) throw notFound("决策");
    const names = machineNames(ctx.db);
    const opinions = ctx.db.select().from(ops).where(eq(ops.decisionId, row.id)).orderBy(asc(ops.createdAt)).all();
    const detail: DecisionDetail = { ...toDecision(row, names), opinions: opinions.map((o) => toOpinion(o, names)) };
    return c.json(detail);
  });

  r.patch("/decisions/:id", async (c) => {
    const input = parseInput(updateDecisionInput, await readJson(c));
    const row = getRow(c.req.param("id"));
    if (!row) throw notFound("决策");
    const ts = nowIso(ctx);
    const decidedAt = input.status === "decided" && row.status !== "decided" ? ts : row.decidedAt;
    ctx.db.update(t).set({ ...input, decidedAt, updatedAt: ts }).where(eq(t.id, row.id)).run();
    return c.json(out(row.id));
  });

  r.post("/decisions/:id/opinions", async (c) => {
    const input = parseInput(opinionInput, await readJson(c));
    const row = getRow(c.req.param("id"));
    if (!row) throw notFound("决策");
    const names = machineNames(ctx.db);
    if (input.clientId) {
      const existing = ctx.db.select().from(ops).where(eq(ops.clientId, input.clientId)).get();
      if (existing) return c.json(toOpinion(existing, names), 200);
    }
    const ts = nowIso(ctx);
    const op = {
      id: crypto.randomUUID(),
      decisionId: row.id,
      sourceType: input.sourceType,
      sourceName: input.sourceName,
      content: input.content,
      machineId: c.get("auth").machine.id,
      clientId: input.clientId ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(ops).values(op).run();
    return c.json(toOpinion(op, names), 201);
  });

  r.post("/decisions/:id/consult", async (c) => {
    const text = await c.req.text();
    const input = parseInput(consultInput, text.trim() ? safeJson(text) : {});
    const row = getRow(c.req.param("id"));
    if (!row) throw notFound("决策");
    const configured = ctx.config.providers.map((p) => p.name);
    if (!configured.length) throw badRequest("服务器还没有配置任何模型（LLM_PROVIDERS 或 config/llm.json），无法咨询");
    if (input.providers) {
      const unknown = input.providers.filter((n) => !configured.includes(n));
      if (unknown.length) throw badRequest(`未配置的模型：${unknown.join(", ")}`);
      if (!input.providers.length) throw badRequest("providers 不能是空数组");
    }
    const rows = await consult(ctx, row, input.providers);
    const names = machineNames(ctx.db);
    return c.json(rows.map((o) => toOpinion(o, names)));
  });

  return r;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest("请求体不是合法 JSON");
  }
}
