// agent 笔记和 profile / principles 文档。
import { Hono } from "hono";
import { and, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { docInput, docKey, listNotesQuery, noteInput, type Doc, type DocKey } from "@life/shared";
import { type AppEnv, type Ctx, nowIso } from "../context.ts";
import { type Db, schema } from "../db/index.ts";
import { parseInput, queryObject, readJson } from "../http.ts";
import { machineNames, toNote } from "../services/mappers.ts";
import { fillRefs } from "./logs.ts";

const notes = schema.agentNotes;

export function getDoc(db: Db, key: DocKey): Doc {
  const row = db.select().from(schema.docs).where(eq(schema.docs.key, key)).get();
  if (!row) return { key, content: "", updatedAt: null, machineName: null };
  const names = machineNames(db);
  return { key, content: row.content, updatedAt: row.updatedAt, machineName: row.machineId ? (names.get(row.machineId) ?? null) : null };
}

export function noteRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();

  r.get("/notes", (c) => {
    const q = parseInput(listNotesQuery, queryObject(c));
    const conds: Array<SQL | undefined> = [];
    if (q.q) {
      const pattern = `%${q.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      conds.push(or(sql`${notes.title} LIKE ${pattern} ESCAPE '\\'`, sql`${notes.summary} LIKE ${pattern} ESCAPE '\\'`));
    }
    if (q.machine) {
      const m = ctx.db.select().from(schema.machines).where(eq(schema.machines.name, q.machine)).get();
      if (!m) return c.json([]);
      conds.push(eq(notes.machineId, m.id));
    }
    if (q.goalId) conds.push(sql`EXISTS (SELECT 1 FROM json_each(${notes.goalIds}) WHERE value = ${q.goalId})`);
    const names = machineNames(ctx.db);
    const rows = ctx.db
      .select()
      .from(notes)
      .where(and(...conds))
      .orderBy(desc(notes.createdAt))
      .limit(q.limit ?? 50)
      .all();
    return c.json(rows.map((n) => toNote(n, names)));
  });

  r.post("/notes", async (c) => {
    const input = parseInput(noteInput, await readJson(c));
    const auth = c.get("auth");
    const names = machineNames(ctx.db);
    if (input.clientId) {
      const existing = ctx.db.select().from(notes).where(eq(notes.clientId, input.clientId)).get();
      if (existing) return c.json(toNote(existing, names), 200);
    }
    const ts = nowIso(ctx);
    const row = {
      id: crypto.randomUUID(),
      title: input.title,
      summary: input.summary,
      goalIds: input.goalIds ?? [],
      refs: fillRefs(input.refs, auth.machine.name),
      machineId: auth.machine.id,
      clientId: input.clientId ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(notes).values(row).run();
    return c.json(toNote(row, names), 201);
  });

  r.get("/docs/:key", (c) => {
    const key = parseInput(docKey, c.req.param("key"));
    return c.json(getDoc(ctx.db, key));
  });

  r.put("/docs/:key", async (c) => {
    const key = parseInput(docKey, c.req.param("key"));
    const input = parseInput(docInput, await readJson(c));
    const ts = nowIso(ctx);
    const machineId = c.get("auth").machine.id;
    ctx.db
      .insert(schema.docs)
      .values({ key, content: input.content, machineId, createdAt: ts, updatedAt: ts })
      .onConflictDoUpdate({ target: schema.docs.key, set: { content: input.content, machineId, updatedAt: ts } })
      .run();
    return c.json(getDoc(ctx.db, key));
  });

  return r;
}

