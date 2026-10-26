// 类型化的 REST 客户端。路由契约见 packages/shared/src/api.ts。
// 生产环境由服务器同源托管，开发时 Vite 把 /api 代理到 8787，所以一律用相对路径。
import type { z } from "zod";
import type {
  AdjustProgressInput,
  AgentNote,
  CreateDecisionInput,
  CreateGoalInput,
  CreateLogInput,
  CreateMachineResult,
  Decision,
  DecisionDetail,
  DecisionOpinion,
  DecisionStatus,
  Doc,
  DocKey,
  GoalDetail,
  GoalNode,
  GoalStatus,
  GoalView,
  JournalEntry,
  JournalInput,
  ListLogsQuery,
  LogEntry,
  Machine,
  Me,
  NoteInput,
  OpinionInput,
  Overview,
  ProgressEvent,
  ProviderStatus,
  Settings,
  UpdateDecisionInput,
  UpdateGoalInput,
  UpdateLogInput,
  updateJournalInput,
  settingsInput,
} from "@life/shared";

export type UpdateJournalInput = z.infer<typeof updateJournalInput>;
export type SettingsInput = z.infer<typeof settingsInput>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let onUnauthorized: (() => void) | null = null;

/** App 启动时注册：任何接口返回 401 都跳到登录页 */
export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

type Query = Record<string, string | number | boolean | null | undefined>;

function qs(query?: Query): string {
  if (!query) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "网络连接失败，请检查服务器是否在运行");
  }

  if (res.status === 401 && path !== "/auth/login") onUnauthorized?.();

  if (!res.ok) {
    let data: { error?: string; details?: unknown } | null = null;
    try {
      data = await res.json();
    } catch {
      // 非 JSON 错误体
    }
    throw new ApiError(res.status, data?.error ?? defaultMessage(res.status), data?.details);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function defaultMessage(status: number): string {
  if (status === 401) return "未登录或登录已过期";
  if (status === 404) return "找不到该内容";
  if (status === 429) return "请求太频繁，请稍后再试";
  if (status >= 500) return `服务器出错（${status}）`;
  return `请求失败（${status}）`;
}

/** 把任意错误转成给用户看的中文文本 */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "未知错误";
}

type Ok = { ok: true };

export const api = {
  // 认证
  login: (password: string) => request<Ok>("POST", "/auth/login", { password }),
  logout: () => request<Ok>("POST", "/auth/logout"),
  me: () => request<Me>("GET", "/me"),
  overview: () => request<Overview>("GET", "/overview"),

  // 机器
  machines: () => request<Machine[]>("GET", "/machines"),
  createMachine: (name: string) => request<CreateMachineResult>("POST", "/machines", { name }),
  revokeMachine: (id: string) => request<Ok>("DELETE", `/machines/${encodeURIComponent(id)}`),

  // 目标
  goals: (status?: GoalStatus) => request<GoalNode[]>("GET", `/goals${qs({ status })}`),
  goal: (id: string) => request<GoalDetail>("GET", `/goals/${encodeURIComponent(id)}`),
  createGoal: (input: CreateGoalInput) => request<GoalView>("POST", "/goals", input),
  updateGoal: (id: string, input: UpdateGoalInput) =>
    request<GoalView>("PATCH", `/goals/${encodeURIComponent(id)}`, input),
  deleteGoal: (id: string) => request<Ok>("DELETE", `/goals/${encodeURIComponent(id)}`),
  adjustGoal: (id: string, input: AdjustProgressInput) =>
    request<{ goal: GoalView; event: ProgressEvent }>(
      "POST",
      `/goals/${encodeURIComponent(id)}/adjust`,
      input,
    ),
  revertEvent: (id: string) =>
    request<{ goal: GoalView; event: ProgressEvent }>(
      "POST",
      `/progress-events/${encodeURIComponent(id)}/revert`,
    ),

  // 记录
  logs: (query: ListLogsQuery) => request<LogEntry[]>("GET", `/logs${qs(query)}`),
  createLog: (input: CreateLogInput) => request<LogEntry>("POST", "/logs", input),
  updateLog: (id: string, input: UpdateLogInput) =>
    request<LogEntry>("PATCH", `/logs/${encodeURIComponent(id)}`, input),
  deleteLog: (id: string) => request<Ok>("DELETE", `/logs/${encodeURIComponent(id)}`),

  // 日记
  journal: (query: { from?: string; to?: string; limit?: number }) =>
    request<JournalEntry[]>("GET", `/journal${qs(query)}`),
  createJournal: (input: JournalInput) => request<JournalEntry>("POST", "/journal", input),
  updateJournal: (id: string, input: UpdateJournalInput) =>
    request<JournalEntry>("PATCH", `/journal/${encodeURIComponent(id)}`, input),
  deleteJournal: (id: string) => request<Ok>("DELETE", `/journal/${encodeURIComponent(id)}`),

  // 决策
  decisions: (status?: DecisionStatus) =>
    request<Decision[]>("GET", `/decisions${qs({ status, limit: 200 })}`),
  decision: (id: string) => request<DecisionDetail>("GET", `/decisions/${encodeURIComponent(id)}`),
  createDecision: (input: CreateDecisionInput) => request<Decision>("POST", "/decisions", input),
  updateDecision: (id: string, input: UpdateDecisionInput) =>
    request<Decision>("PATCH", `/decisions/${encodeURIComponent(id)}`, input),
  addOpinion: (id: string, input: OpinionInput) =>
    request<DecisionOpinion>("POST", `/decisions/${encodeURIComponent(id)}/opinions`, input),
  consult: (id: string) =>
    request<DecisionOpinion[]>("POST", `/decisions/${encodeURIComponent(id)}/consult`, {}),

  // 笔记
  notes: (query: { q?: string; machine?: string; goalId?: string; limit?: number }) =>
    request<AgentNote[]>("GET", `/notes${qs(query)}`),
  createNote: (input: NoteInput) => request<AgentNote>("POST", "/notes", input),

  // 文档与设置
  doc: (key: DocKey) => request<Doc>("GET", `/docs/${key}`),
  saveDoc: (key: DocKey, content: string) => request<Doc>("PUT", `/docs/${key}`, { content }),
  settings: () => request<Settings>("GET", "/settings"),
  updateSettings: (input: SettingsInput) => request<Settings>("PATCH", "/settings", input),
  providers: () => request<ProviderStatus[]>("GET", "/providers"),

  /** 导出全部数据，返回原始文本，由调用方触发下载 */
  exportData: async (): Promise<Blob> => {
    const res = await fetch("/api/export", { credentials: "same-origin" });
    if (res.status === 401) onUnauthorized?.();
    if (!res.ok) throw new ApiError(res.status, defaultMessage(res.status));
    return res.blob();
  },
};
