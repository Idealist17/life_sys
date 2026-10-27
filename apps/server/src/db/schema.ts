// SQLite 表结构。列名 snake_case，TS 属性 camelCase（与 API 字段一致）。
// 改完后在 apps/server 下跑 `bun run db:generate` 生成迁移。
import {
  type AnySQLiteColumn,
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import type {
  ChatBlock,
  DecisionOption,
  LogAnalysis,
  OpinionContent,
  ProgressValue,
  Ref,
} from "@life/shared";

const timestamps = {
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
};

export const machines = sqliteTable("machines", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  kind: text("kind", { enum: ["web", "computer"] }).notNull(),
  /** sha256(token) hex；web 和已吊销的机器为 null */
  tokenHash: text("token_hash").unique(),
  lastSeenAt: text("last_seen_at"),
  /** 吊销后保留记录，历史数据仍能显示来源机器名 */
  revokedAt: text("revoked_at"),
  ...timestamps,
});

export const sessions = sqliteTable("sessions", {
  /** sha256(cookie 里的会话 id) hex */
  id: text("id").primaryKey(),
  expiresAt: text("expires_at").notNull(),
  ...timestamps,
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
  ...timestamps,
});

export const goals = sqliteTable(
  "goals",
  {
    id: text("id").primaryKey(),
    parentId: text("parent_id").references((): AnySQLiteColumn => goals.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status", { enum: ["active", "paused", "done", "dropped"] })
      .notNull()
      .default("active"),
    important: integer("important", { mode: "boolean" }).notNull().default(false),
    urgent: integer("urgent", { mode: "boolean" }).notNull().default(false),
    dueDate: text("due_date"),
    manualProgress: real("manual_progress").notNull().default(0),
    kind: text("kind", { enum: ["one_time", "cumulative", "habit"] }),
    weight: real("weight").notNull().default(1),
    targetValue: real("target_value"),
    currentValue: real("current_value").notNull().default(0),
    unit: text("unit"),
    targetCount: integer("target_count"),
    period: text("period", { enum: ["day", "week"] }),
    startDate: text("start_date"),
    endDate: text("end_date"),
    plannedDate: text("planned_date"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdMachineId: text("created_machine_id").references(() => machines.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (t) => [index("goals_parent_idx").on(t.parentId)],
);

export const logEntries = sqliteTable(
  "log_entries",
  {
    id: text("id").primaryKey(),
    date: text("date").notNull(),
    goalId: text("goal_id").references(() => goals.id, { onDelete: "set null" }),
    content: text("content").notNull(),
    amount: real("amount"),
    minutes: integer("minutes"),
    source: text("source", { enum: ["user", "agent"] }).notNull(),
    machineId: text("machine_id")
      .notNull()
      .references(() => machines.id),
    refs: text("refs", { mode: "json" }).$type<Ref[]>().notNull(),
    clientId: text("client_id").unique(),
    analysisStatus: text("analysis_status", {
      enum: ["pending", "done", "skipped", "failed"],
    }).notNull(),
    analysis: text("analysis", { mode: "json" }).$type<LogAnalysis>(),
    ...timestamps,
  },
  (t) => [
    index("log_entries_date_idx").on(t.date),
    index("log_entries_goal_idx").on(t.goalId),
    index("log_entries_analysis_idx").on(t.analysisStatus),
  ],
);

export const progressEvents = sqliteTable(
  "progress_events",
  {
    id: text("id").primaryKey(),
    goalId: text("goal_id")
      .notNull()
      .references(() => goals.id, { onDelete: "cascade" }),
    field: text("field", {
      enum: ["currentValue", "manualProgress", "status", "weight"],
    }).notNull(),
    before: text("before", { mode: "json" }).$type<ProgressValue>(),
    after: text("after", { mode: "json" }).$type<ProgressValue>(),
    reason: text("reason").notNull(),
    source: text("source", { enum: ["user", "agent", "server_llm"] }).notNull(),
    machineId: text("machine_id").references(() => machines.id),
    /** 不设外键：记录删除后事件仍保留，用于审计 */
    logEntryId: text("log_entry_id"),
    revertedAt: text("reverted_at"),
    ...timestamps,
  },
  (t) => [
    index("progress_events_goal_idx").on(t.goalId),
    index("progress_events_log_idx").on(t.logEntryId),
  ],
);

export const journalEntries = sqliteTable(
  "journal_entries",
  {
    id: text("id").primaryKey(),
    date: text("date").notNull(),
    mood: integer("mood").notNull(),
    energy: integer("energy"),
    content: text("content").notNull().default(""),
    tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
    machineId: text("machine_id")
      .notNull()
      .references(() => machines.id),
    clientId: text("client_id").unique(),
    ...timestamps,
  },
  (t) => [index("journal_entries_date_idx").on(t.date)],
);

export const decisions = sqliteTable("decisions", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  context: text("context").notNull().default(""),
  options: text("options", { mode: "json" }).$type<DecisionOption[]>().notNull(),
  status: text("status", { enum: ["open", "decided", "reviewed"] })
    .notNull()
    .default("open"),
  chosen: text("chosen"),
  rationale: text("rationale"),
  decidedAt: text("decided_at"),
  reviewAt: text("review_at"),
  outcome: text("outcome"),
  goalIds: text("goal_ids", { mode: "json" }).$type<string[]>().notNull(),
  machineId: text("machine_id")
    .notNull()
    .references(() => machines.id),
  clientId: text("client_id").unique(),
  ...timestamps,
});

export const decisionOpinions = sqliteTable(
  "decision_opinions",
  {
    id: text("id").primaryKey(),
    decisionId: text("decision_id")
      .notNull()
      .references(() => decisions.id, { onDelete: "cascade" }),
    sourceType: text("source_type", { enum: ["model", "agent", "user"] }).notNull(),
    sourceName: text("source_name").notNull(),
    content: text("content", { mode: "json" }).$type<OpinionContent>().notNull(),
    machineId: text("machine_id").references(() => machines.id),
    clientId: text("client_id").unique(),
    ...timestamps,
  },
  (t) => [index("decision_opinions_decision_idx").on(t.decisionId)],
);

export const agentNotes = sqliteTable("agent_notes", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  goalIds: text("goal_ids", { mode: "json" }).$type<string[]>().notNull(),
  refs: text("refs", { mode: "json" }).$type<Ref[]>().notNull(),
  machineId: text("machine_id")
    .notNull()
    .references(() => machines.id),
  clientId: text("client_id").unique(),
  ...timestamps,
});

export const docs = sqliteTable("docs", {
  key: text("key", { enum: ["profile", "principles"] }).primaryKey(),
  content: text("content").notNull(),
  machineId: text("machine_id").references(() => machines.id),
  ...timestamps,
});

// ---------- 知识库消化任务 ----------
// 全文索引 kb_fts（FTS5 trigram）是派生数据，由 services/kb 在启动时建，不在这里声明。

export const kbJobs = sqliteTable(
  "kb_jobs",
  {
    id: text("id").primaryKey(),
    status: text("status", { enum: ["queued", "running", "done", "failed"] }).notNull(),
    rawPath: text("raw_path").notNull(),
    title: text("title").notNull(),
    changedPaths: text("changed_paths", { mode: "json" }).$type<string[]>().notNull(),
    commit: text("commit"),
    error: text("error"),
    machineId: text("machine_id")
      .notNull()
      .references(() => machines.id),
    clientId: text("client_id").unique(),
    finishedAt: text("finished_at"),
    ...timestamps,
  },
  (t) => [index("kb_jobs_status_idx").on(t.status)],
);

// ---------- 服务器端 agent 对话 ----------

export const chatConversations = sqliteTable("chat_conversations", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  status: text("status", { enum: ["active", "ended"] }).notNull().default("active"),
  noteId: text("note_id").references(() => agentNotes.id),
  machineId: text("machine_id")
    .notNull()
    .references(() => machines.id),
  ...timestamps,
});

export const chatMessages = sqliteTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => chatConversations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    blocks: text("blocks", { mode: "json" }).$type<ChatBlock[]>().notNull(),
    provider: text("provider"),
    clientId: text("client_id").unique(),
    ...timestamps,
  },
  (t) => [index("chat_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);
