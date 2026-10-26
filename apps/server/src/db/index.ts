// 打开 SQLite、跑迁移、保证 web 机器存在。
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import * as schema from "./schema.ts";

export { schema };
export type Db = ReturnType<typeof drizzle<typeof schema>>;

export const MIGRATIONS_DIR = join(import.meta.dir, "../../drizzle");
export const WEB_MACHINE = "web";

export function openDatabase(path: string): { db: Db; sqlite: Database } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sqlite = new Database(path, { create: true });
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  const db = drizzle({ client: sqlite, schema });
  migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  ensureWebMachine(db);
  return { db, sqlite };
}

export function ensureWebMachine(db: Db) {
  const existing = db.select().from(schema.machines).where(eq(schema.machines.name, WEB_MACHINE)).get();
  if (existing) return existing;
  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    name: WEB_MACHINE,
    kind: "web" as const,
    tokenHash: null,
    lastSeenAt: null,
    revokedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  db.insert(schema.machines).values(row).run();
  return row;
}
