
import type { Settings } from "@life/shared";
import { schema } from "../db/index.ts";
import type { DbOrTx } from "./progress.ts";

const DEFAULTS: Settings = { journalToLlm: false };

export function getSettings(db: DbOrTx): Settings {
  const out: Settings = { ...DEFAULTS };
  for (const row of db.select().from(schema.settings).all()) {
    if (row.key === "journalToLlm" && typeof row.value === "boolean") out.journalToLlm = row.value;
  }
  return out;
}

export function updateSettings(db: DbOrTx, patch: Partial<Settings>, ts: string): Settings {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    db.insert(schema.settings)
      .values({ key, value, createdAt: ts, updatedAt: ts })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt: ts } })
      .run();
  }
  return getSettings(db);
}

