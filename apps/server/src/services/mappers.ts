// 数据库行 → API 输出（补 machineName）。
import type {
  AgentNote,
  Decision,
  DecisionOpinion,
  JournalEntry,
  LogEntry,
  Machine,
  ProgressEvent,
} from "@life/shared";
import type { MachineRow } from "../context.ts";
import { type Db, schema } from "../db/index.ts";

type Row<T extends { $inferSelect: unknown }> = T["$inferSelect"];

/** 机器表很小，整表读成 id → name */
export function machineNames(db: Db): Map<string, string> {
  return new Map(db.select({ id: schema.machines.id, name: schema.machines.name }).from(schema.machines).all().map((m) => [m.id, m.name]));
}

const nameOf = (names: Map<string, string>, id: string | null) => (id ? (names.get(id) ?? null) : null);

export function toMachine(m: MachineRow): Machine {
  return { id: m.id, name: m.name, kind: m.kind, lastSeenAt: m.lastSeenAt, createdAt: m.createdAt };
}

export function toLog(r: Row<typeof schema.logEntries>, names: Map<string, string>): LogEntry {
  return { ...r, machineName: nameOf(names, r.machineId) ?? "" };
}

export function toEvent(r: Row<typeof schema.progressEvents>, names: Map<string, string>): ProgressEvent {
  const { updatedAt: _u, ...rest } = r;
  return { ...rest, before: r.before ?? null, after: r.after ?? null, machineName: nameOf(names, r.machineId) };
}

export function toJournal(r: Row<typeof schema.journalEntries>, names: Map<string, string>): JournalEntry {
  const { clientId: _c, ...rest } = r;
  return { ...rest, machineName: nameOf(names, r.machineId) ?? "" };
}

export function toDecision(r: Row<typeof schema.decisions>, names: Map<string, string>): Decision {
  const { clientId: _c, ...rest } = r;
  return { ...rest, machineName: nameOf(names, r.machineId) ?? "" };
}

export function toOpinion(r: Row<typeof schema.decisionOpinions>, names: Map<string, string>): DecisionOpinion {
  const { clientId: _c, updatedAt: _u, ...rest } = r;
  return { ...rest, machineName: nameOf(names, r.machineId) };
}

export function toNote(r: Row<typeof schema.agentNotes>, names: Map<string, string>): AgentNote {
  return { ...r, machineName: nameOf(names, r.machineId) ?? "" };
}
