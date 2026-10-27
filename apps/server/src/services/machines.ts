// 机器与 token。路由和 cli.ts 共用。
import { randomBytes } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type Db, schema, WEB_MACHINE } from "../db/index.ts";
import { sha256 } from "../hash.ts";
import { HttpError, notFound } from "../http.ts";
import type { MachineRow } from "../context.ts";

const t = schema.machines;

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 未吊销的机器 */
export function listMachines(db: Db): MachineRow[] {
  return db.select().from(t).where(isNull(t.revokedAt)).orderBy(asc(t.createdAt)).all();
}

/**
 * 新建电脑端机器，返回明文 token（只这一次）。
 * 同名机器已吊销时复用原记录并发新 token，历史记录的来源仍连得上。
 */
export function createMachine(db: Db, name: string, now = new Date()): { machine: MachineRow; token: string } {
  const token = newToken();
  const ts = now.toISOString();
  const existing = db.select().from(t).where(eq(t.name, name)).get();
  if (existing) {
    if (existing.kind === "web" || !existing.revokedAt) throw new HttpError(409, `机器名 ${name} 已存在`);
    db.update(t).set({ tokenHash: sha256(token), revokedAt: null, lastSeenAt: null, updatedAt: ts }).where(eq(t.id, existing.id)).run();
    return { machine: db.select().from(t).where(eq(t.id, existing.id)).get()!, token };
  }
  const row: MachineRow = {
    id: crypto.randomUUID(),
    name,
    kind: "computer",
    tokenHash: sha256(token),
    lastSeenAt: null,
    revokedAt: null,
    createdAt: ts,
    updatedAt: ts,
  };
  db.insert(t).values(row).run();
  return { machine: row, token };
}

/** 吊销：清掉 token 哈希，保留记录 */
export function revokeMachine(db: Db, where: { id: string } | { name: string }, now = new Date()) {
  const m = db
    .select()
    .from(t)
    .where(and("id" in where ? eq(t.id, where.id) : eq(t.name, where.name), isNull(t.revokedAt)))
    .get();
  if (!m) throw notFound("机器");
  if (m.kind === "web" || m.name === WEB_MACHINE) throw new HttpError(400, "不能删除 web 机器");
  const ts = now.toISOString();
  db.update(t).set({ tokenHash: null, revokedAt: ts, updatedAt: ts }).where(eq(t.id, m.id)).run();
}

/**
 * 给机器换一个新 token（旧的立即失效），返回明文。不存在就新建；已吊销的恢复。
 * 服务器端 agent 每次启动用它拿自己的身份，明文只留在内存里。
 */
export function rotateToken(db: Db, name: string, now = new Date()): { machine: MachineRow; token: string } {
  const existing = db.select().from(t).where(eq(t.name, name)).get();
  if (!existing) return createMachine(db, name, now);
  if (existing.kind === "web") throw new HttpError(400, "不能给 web 机器发 token");
  const token = newToken();
  db.update(t)
    .set({ tokenHash: sha256(token), revokedAt: null, updatedAt: now.toISOString() })
    .where(eq(t.id, existing.id))
    .run();
  return { machine: db.select().from(t).where(eq(t.id, existing.id)).get()!, token };
}

export function findByToken(db: Db, token: string): MachineRow | undefined {
  return db
    .select()
    .from(t)
    .where(and(eq(t.tokenHash, sha256(token)), isNull(t.revokedAt)))
    .get();
}
