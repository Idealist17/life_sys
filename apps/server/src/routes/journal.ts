// 情绪/日记。内容默认不进服务器端 LLM。
import { Hono } from "hono";
import { and, desc, eq, gte, lte, type SQL } from "drizzle-orm";
import { journalInput, listJournalQuery, updateJournalInput } from "@life/shared";
import { type AppEnv, type Ctx, nowIso, todayOf } from "../context.ts";
import { schema } from "../db/index.ts";
import { notFound, parseInput, queryObject, readJson } from "../http.ts";
import { machineNames, toJournal } from "../services/mappers.ts";

const t = schema.journalEntries;

export function journalRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const out = (id: string) => toJournal(ctx.db.select().from(t).where(eq(t.id, id)).get()!, machineNames(ctx.db));

  r.get("/journal", (c) => {
    const q = parseInput(listJournalQuery, queryObject(c));
    const conds: Array<SQL | undefined> = [];
    if (q.from) conds.push(gte(t.date, q.from));
    if (q.to) conds.push(lte(t.date, q.to));
    const names = machineNames(ctx.db);
    const rows = ctx.db
      .select()
      .from(t)
      .where(and(...conds))
      .orderBy(desc(t.date), desc(t.createdAt))
      .limit(q.limit ?? 100)
      .all();
    return c.json(rows.map((j) => toJournal(j, names)));
  });

  r.post("/journal", async (c) => {
    const input = parseInput(journalInput, await readJson(c));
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
        date: input.date ?? todayOf(ctx),
        mood: input.mood,
        energy: input.energy ?? null,
        content: input.content ?? "",
        tags: input.tags ?? [],
        machineId: c.get("auth").machine.id,
        clientId: input.clientId ?? null,
        createdAt: ts,
        updatedAt: ts,
      })
      .run();
    return c.json(out(id), 201);
  });

  r.patch("/journal/:id", async (c) => {
    const input = parseInput(updateJournalInput, await readJson(c));
    const row = ctx.db.select().from(t).where(eq(t.id, c.req.param("id"))).get();
    if (!row) throw notFound("日记");
    ctx.db.update(t).set({ ...input, updatedAt: nowIso(ctx) }).where(eq(t.id, row.id)).run();
    return c.json(out(row.id));
  });

  r.delete("/journal/:id", (c) => {
    const row = ctx.db.select().from(t).where(eq(t.id, c.req.param("id"))).get();
    if (!row) throw notFound("日记");
    ctx.db.delete(t).where(eq(t.id, row.id)).run();
    return c.json({ ok: true });
  });

  return r;
}
