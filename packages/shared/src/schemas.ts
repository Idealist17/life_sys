// API 契约：服务器、网页、MCP 共用。字段一律 camelCase。
import { z } from "zod";

// ---------- 基础 ----------

export const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");

export const id = z.string().min(1);

/** 本机文件引用。path 是工作区相对路径，服务器只存引用不存内容 */
export const refSchema = z.object({
  machine: z.string().min(1),
  workspace: z.string().optional(),
  path: z.string().min(1),
  note: z.string().optional(),
});
export type Ref = z.infer<typeof refSchema>;

/** 读取方视角的引用：MCP 按本机名算出 readableHere */
export type RefView = Ref & { readableHere: boolean };

/** agent 写入时 machine 可省略，服务器按 token 补上 */
export const refInputSchema = refSchema.extend({ machine: z.string().min(1).optional() });
export type RefInput = z.infer<typeof refInputSchema>;

export const clientId = z.string().min(1).max(200);

// ---------- 枚举 ----------

export const goalStatus = z.enum(["active", "paused", "done", "dropped"]);
export type GoalStatus = z.infer<typeof goalStatus>;

export const subgoalKind = z.enum(["one_time", "cumulative", "habit"]);
export type SubgoalKind = z.infer<typeof subgoalKind>;

export const habitPeriod = z.enum(["day", "week"]);
export type HabitPeriod = z.infer<typeof habitPeriod>;

export const quadrant = z.enum(["Q1", "Q2", "Q3", "Q4"]);
export type Quadrant = z.infer<typeof quadrant>;

export const entrySource = z.enum(["user", "agent"]);
export type EntrySource = z.infer<typeof entrySource>;

export const eventSource = z.enum(["user", "agent", "server_llm"]);
export type EventSource = z.infer<typeof eventSource>;

export const analysisStatus = z.enum(["pending", "done", "skipped", "failed"]);
export type AnalysisStatus = z.infer<typeof analysisStatus>;

export const decisionStatus = z.enum(["open", "decided", "reviewed"]);
export type DecisionStatus = z.infer<typeof decisionStatus>;

export const opinionSourceType = z.enum(["model", "agent", "user"]);
export type OpinionSourceType = z.infer<typeof opinionSourceType>;

export const docKey = z.enum(["profile", "principles"]);
export type DocKey = z.infer<typeof docKey>;

/** 可通过 adjust_progress / progress_events 记录的字段 */
export const progressField = z.enum(["currentValue", "manualProgress", "status", "weight"]);
export type ProgressField = z.infer<typeof progressField>;

// ---------- 实体（API 输出） ----------

export interface Machine {
  id: string;
  name: string;
  kind: "web" | "computer";
  lastSeenAt: string | null;
  createdAt: string;
}

export interface Goal {
  id: string;
  parentId: string | null;
  title: string;
  description: string;
  status: GoalStatus;
  // 大目标
  important: boolean;
  urgent: boolean;
  dueDate: string | null;
  /** 0-1，没有子目标时使用 */
  manualProgress: number;
  // 细分目标
  kind: SubgoalKind | null;
  weight: number;
  targetValue: number | null;
  currentValue: number;
  unit: string | null;
  targetCount: number | null;
  period: HabitPeriod | null;
  startDate: string | null;
  endDate: string | null;
  plannedDate: string | null;
  sortOrder: number;
  createdMachineId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HabitStats {
  /** 窗口内达成次数（每个周期最多算 targetCount 次） */
  achieved: number;
  /** 窗口内应达次数 */
  expected: number;
  /**
   * 窗口内遵守率 achieved/expected，范围 0–1。应达为 0 时是 0。
   * 没有 endDate 时窗口是最近 30 天（周习惯 5 个自然周）。
   * 只用于展示，不参与父目标汇总。
   */
  adherence: number;
  /** 当前连续达标的周期数（天或周） */
  streak: number;
  /** 当前周期已完成次数 */
  currentPeriodCount: number;
  currentPeriodDone: boolean;
  windowStart: string;
  windowEnd: string;
}

export interface GoalView extends Goal {
  /** 0-1。习惯子目标是完成度，不是遵守率。 */
  progress: number;
  /** 细分目标继承大目标的象限 */
  quadrant: Quadrant;
  habit: HabitStats | null;
}

export interface GoalNode extends GoalView {
  children: GoalView[];
}

export interface DailyTask {
  goalId: string;
  parentId: string;
  parentTitle: string;
  title: string;
  kind: "habit" | "one_time";
  quadrant: Quadrant;
  unit: string | null;
  period: HabitPeriod | null;
  targetCount: number | null;
  /** habit：当前周期完成次数；one_time：0 或 1 */
  doneCount: number;
  done: boolean;
  plannedDate: string | null;
  /** one_time 计划日期已过但未完成 */
  overdue: boolean;
}

export interface LogAnalysis {
  summary: string;
  tags: string[];
  matchedGoalId: string | null;
  suggestedAmount: number | null;
  model?: string;
  error?: string;
}

export interface LogEntry {
  id: string;
  date: string;
  goalId: string | null;
  content: string;
  amount: number | null;
  minutes: number | null;
  source: EntrySource;
  machineId: string;
  machineName: string;
  refs: Ref[];
  clientId: string | null;
  analysisStatus: AnalysisStatus;
  analysis: LogAnalysis | null;
  createdAt: string;
  updatedAt: string;
}

export type ProgressValue = number | string | null;

export interface ProgressEvent {
  id: string;
  goalId: string;
  field: ProgressField;
  before: ProgressValue;
  after: ProgressValue;
  reason: string;
  source: EventSource;
  machineId: string | null;
  machineName: string | null;
  logEntryId: string | null;
  revertedAt: string | null;
  createdAt: string;
}

export interface JournalEntry {
  id: string;
  date: string;
  mood: number;
  energy: number | null;
  content: string;
  tags: string[];
  machineId: string;
  machineName: string;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionOption {
  title: string;
  detail?: string;
}

export interface Decision {
  id: string;
  title: string;
  context: string;
  options: DecisionOption[];
  status: DecisionStatus;
  chosen: string | null;
  rationale: string | null;
  decidedAt: string | null;
  reviewAt: string | null;
  outcome: string | null;
  goalIds: string[];
  machineId: string;
  machineName: string;
  createdAt: string;
  updatedAt: string;
}

export const opinionContentSchema = z.object({
  upper: z.string().optional(),
  middle: z.string().optional(),
  lower: z.string().optional(),
  recommendation: z.string().optional(),
  risks: z.array(z.string()).optional(),
  /** 自由文本，用户或 agent 的补充 */
  text: z.string().optional(),
  /** 模型调用失败时的错误 */
  error: z.string().optional(),
});
export type OpinionContent = z.infer<typeof opinionContentSchema>;

export interface DecisionOpinion {
  id: string;
  decisionId: string;
  sourceType: OpinionSourceType;
  sourceName: string;
  content: OpinionContent;
  machineId: string | null;
  machineName: string | null;
  createdAt: string;
}

export interface DecisionDetail extends Decision {
  opinions: DecisionOpinion[];
}

export interface AgentNote {
  id: string;
  title: string;
  summary: string;
  goalIds: string[];
  refs: Ref[];
  machineId: string;
  machineName: string;
  clientId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Doc {
  key: DocKey;
  content: string;
  updatedAt: string | null;
  machineName: string | null;
}

export interface Settings {
  /** 日记是否允许进服务器端 LLM，默认 false */
  journalToLlm: boolean;
}

export interface Me {
  machine: Machine;
  today: string;
  timeZone: string;
  dayStartHour: number;
}

export interface ProviderStatus {
  name: string;
  type: "openai" | "anthropic";
  model: string;
  baseUrl: string;
  isAnalyzer: boolean;
}

export interface JournalDigest {
  date: string;
  mood: number;
  energy: number | null;
  tags: string[];
  /** 正文前 80 字 */
  excerpt: string;
}

export interface Overview {
  me: Me;
  docs: { profile: Doc; principles: Doc };
  goals: GoalNode[];
  todayTasks: DailyTask[];
  todayLogs: LogEntry[];
  journal7d: JournalDigest[];
  openDecisions: Decision[];
  recentNotes: AgentNote[];
  /** 待本地 agent 补做分析的记录数（pending + failed） */
  unanalyzedLogs: number;
}

// ---------- 输入 ----------

export const loginInput = z.object({ password: z.string().min(1) });

export const createMachineInput = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, "机器名只能用字母、数字、点、下划线、横线"),
});
export interface CreateMachineResult {
  machine: Machine;
  /** 明文 token，只返回这一次 */
  token: string;
}

const goalFields = {
  title: z.string().min(1).max(200),
  description: z.string().max(10_000).optional(),
  status: goalStatus.optional(),
  important: z.boolean().optional(),
  urgent: z.boolean().optional(),
  dueDate: dateStr.nullable().optional(),
  manualProgress: z.number().min(0).max(1).optional(),
  kind: subgoalKind.optional(),
  weight: z.number().min(0).max(1000).optional(),
  targetValue: z.number().positive().nullable().optional(),
  currentValue: z.number().optional(),
  unit: z.string().max(32).nullable().optional(),
  targetCount: z.number().int().positive().nullable().optional(),
  period: habitPeriod.nullable().optional(),
  startDate: dateStr.nullable().optional(),
  endDate: dateStr.nullable().optional(),
  plannedDate: dateStr.nullable().optional(),
  sortOrder: z.number().int().optional(),
};

export const createGoalInput = z
  .object({ parentId: id.nullable().optional(), ...goalFields })
  .superRefine((g, ctx) => {
    if (!g.parentId) return;
    if (!g.kind) {
      ctx.addIssue({ code: "custom", path: ["kind"], message: "细分目标必须指定 kind" });
      return;
    }
    if (g.kind === "cumulative" && !g.targetValue) {
      ctx.addIssue({ code: "custom", path: ["targetValue"], message: "累积型需要 targetValue" });
    }
    if (g.kind === "habit" && (!g.targetCount || !g.period)) {
      ctx.addIssue({ code: "custom", path: ["targetCount"], message: "习惯型需要 targetCount 和 period" });
    }
  });
export type CreateGoalInput = z.infer<typeof createGoalInput>;

export const updateGoalInput = z
  .object({
    ...goalFields,
    title: goalFields.title.optional(),
    /** 写进 progress_events 的理由（进度相关字段变化时） */
    reason: z.string().max(1000).optional(),
  })
  .strict();
export type UpdateGoalInput = z.infer<typeof updateGoalInput>;

export const adjustProgressInput = z.object({
  field: progressField,
  /** 设为该值。currentValue/manualProgress/weight 为数字，status 为 goalStatus */
  value: z.union([z.number(), goalStatus]).optional(),
  /** 仅 currentValue：在当前值基础上增减 */
  delta: z.number().optional(),
  reason: z.string().min(1).max(1000),
  logEntryId: id.optional(),
}).refine((v) => (v.value === undefined) !== (v.delta === undefined), {
  message: "value 和 delta 必须且只能给一个",
});
export type AdjustProgressInput = z.infer<typeof adjustProgressInput>;

export const createLogInput = z.object({
  date: dateStr.optional(),
  goalId: id.nullable().optional(),
  content: z.string().min(1).max(10_000),
  amount: z.number().nullable().optional(),
  minutes: z.number().int().min(0).nullable().optional(),
  refs: z.array(refInputSchema).optional(),
  clientId: clientId.optional(),
  /** 默认 true：服务器端后台粗分析 */
  analyze: z.boolean().optional(),
});
export type CreateLogInput = z.infer<typeof createLogInput>;

export const updateLogInput = z
  .object({
    date: dateStr.optional(),
    goalId: id.nullable().optional(),
    content: z.string().min(1).max(10_000).optional(),
    amount: z.number().nullable().optional(),
    minutes: z.number().int().min(0).nullable().optional(),
    refs: z.array(refInputSchema).optional(),
    analysisStatus: analysisStatus.optional(),
    analysis: z
      .object({
        summary: z.string(),
        tags: z.array(z.string()),
        matchedGoalId: z.string().nullable(),
        suggestedAmount: z.number().nullable(),
        model: z.string().optional(),
      })
      .optional(),
  })
  .strict();
export type UpdateLogInput = z.infer<typeof updateLogInput>;

export const listLogsQuery = z.object({
  date: dateStr.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  goalId: id.optional(),
  analysisStatus: analysisStatus.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type ListLogsQuery = z.infer<typeof listLogsQuery>;

export const journalInput = z.object({
  date: dateStr.optional(),
  mood: z.number().int().min(1).max(10),
  energy: z.number().int().min(1).max(10).nullable().optional(),
  content: z.string().max(50_000).optional(),
  tags: z.array(z.string().max(32)).optional(),
  clientId: clientId.optional(),
});
export type JournalInput = z.infer<typeof journalInput>;

export const updateJournalInput = z
  .object({
    date: dateStr.optional(),
    mood: z.number().int().min(1).max(10).optional(),
    energy: z.number().int().min(1).max(10).nullable().optional(),
    content: z.string().max(50_000).optional(),
    tags: z.array(z.string().max(32)).optional(),
  })
  .strict();

export const listJournalQuery = z.object({
  from: dateStr.optional(),
  to: dateStr.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const decisionOptionSchema = z.object({ title: z.string().min(1), detail: z.string().optional() });

export const createDecisionInput = z.object({
  title: z.string().min(1).max(200),
  context: z.string().max(50_000).optional(),
  options: z.array(decisionOptionSchema).optional(),
  goalIds: z.array(id).optional(),
  reviewAt: dateStr.nullable().optional(),
  clientId: clientId.optional(),
});
export type CreateDecisionInput = z.infer<typeof createDecisionInput>;

export const updateDecisionInput = z
  .object({
    title: z.string().min(1).max(200).optional(),
    context: z.string().max(50_000).optional(),
    options: z.array(decisionOptionSchema).optional(),
    goalIds: z.array(id).optional(),
    status: decisionStatus.optional(),
    chosen: z.string().nullable().optional(),
    rationale: z.string().nullable().optional(),
    reviewAt: dateStr.nullable().optional(),
    outcome: z.string().nullable().optional(),
  })
  .strict();
export type UpdateDecisionInput = z.infer<typeof updateDecisionInput>;

export const listDecisionsQuery = z.object({
  status: decisionStatus.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const opinionInput = z.object({
  sourceType: opinionSourceType,
  sourceName: z.string().min(1).max(100),
  content: opinionContentSchema,
  clientId: clientId.optional(),
});
export type OpinionInput = z.infer<typeof opinionInput>;

export const consultInput = z.object({
  /** 只问这几家（provider name）；不填则全部 */
  providers: z.array(z.string()).optional(),
});

export const noteInput = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(50_000),
  goalIds: z.array(id).optional(),
  refs: z.array(refInputSchema).optional(),
  clientId: clientId.optional(),
});
export type NoteInput = z.infer<typeof noteInput>;

export const listNotesQuery = z.object({
  q: z.string().optional(),
  machine: z.string().optional(),
  goalId: id.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const docInput = z.object({ content: z.string().max(100_000) });

export const settingsInput = z.object({ journalToLlm: z.boolean().optional() }).strict();

// ---------- 服务器端 LLM 输出 ----------

/** 粗分析：模型必须返回这个结构 */
export const logAnalysisOutput = z.object({
  matchedGoalId: z.string().nullable(),
  suggestedAmount: z.number().nullable(),
  summary: z.string().max(200),
  tags: z.array(z.string()).max(10),
});
export type LogAnalysisOutput = z.infer<typeof logAnalysisOutput>;

/** 多模型咨询：每家模型必须返回这个结构 */
export const consultOutput = z.object({
  upper: z.string(),
  middle: z.string(),
  lower: z.string(),
  recommendation: z.string(),
  risks: z.array(z.string()),
});
export type ConsultOutput = z.infer<typeof consultOutput>;

/** 服务器端 LLM 单次自动调整累积型进度的上限：目标总量的 20% */
export const SERVER_LLM_MAX_DELTA_RATIO = 0.2;

export interface ApiError {
  error: string;
  details?: unknown;
}
