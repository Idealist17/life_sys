// 类型化的 REST 客户端。路由契约见 packages/shared/src/api.ts。
// 生产环境由服务器同源托管，开发时 Vite 把 /api 代理到 8787，所以一律用相对路径。
import type { z } from "zod";
import { createSseParser, parseChatEvent } from "@life/shared";
import type {
  AdjustProgressInput,
  AgentNote,
  ChatConfirmInput,
  ChatConversation,
  ChatConversationDetail,
  ChatSendInput,
  ChatStreamEvent,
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
  KbFile,
  KbInboxInput,
  KbJob,
  KbJobStatus,
  KbSearchHit,
  KbTree,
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

const NETWORK_ERROR = "网络连接失败，请检查服务器是否在运行";

/** body 是 FormData 时按 multipart 发（浏览器自己带 boundary），否则按 JSON */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  const isForm = body instanceof FormData;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined || isForm ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, NETWORK_ERROR);
  }

  if (res.status === 401 && path !== "/auth/login") onUnauthorized?.();

  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function toApiError(res: Response): Promise<ApiError> {
  let data: { error?: string; details?: unknown } | null = null;
  try {
    data = await res.json();
  } catch {
    // 非 JSON 错误体
  }
  return new ApiError(res.status, data?.error ?? defaultMessage(res.status), data?.details);
}

/**
 * POST 一个返回 text/event-stream 的接口，每解析出一个 ChatStreamEvent 回调一次。
 * 非 2xx 时抛 ApiError（不读流）；流读到一半断开时抛 status=0 的 ApiError。
 */
async function stream(path: string, body: unknown, onEvent: (e: ChatStreamEvent) => void, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(0, NETWORK_ERROR);
  }
  if (res.status === 401) onUnauthorized?.();
  if (!res.ok) throw await toApiError(res);
  if (!res.body) throw new ApiError(0, "浏览器不支持流式读取");

  const parser = createSseParser((data) => {
    const e = parseChatEvent(data);
    if (e) onEvent(e);
  });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(value);
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(0, "连接中断，回复可能不完整");
  }
  parser.end();
}

function defaultMessage(status: number): string {
  if (status === 401) return "未登录或登录已过期";
  if (status === 404) return "找不到该内容";
  if (status === 409) return "操作冲突，请稍后再试";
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

  // 知识库
  kbTree: () => request<KbTree>("GET", "/kb/tree"),
  kbFile: (path: string) => request<KbFile>("GET", `/kb/file${qs({ path })}`),
  kbSearch: (q: string, limit = 30) => request<KbSearchHit[]>("GET", `/kb/search${qs({ q, limit })}`),
  kbSync: () => request<KbTree>("POST", "/kb/sync"),
  /** 带文件时用 multipart（字段同 JSON，digest 写成 "true"/"false"），否则 JSON */
  kbInbox: (input: KbInboxInput, file?: File | null) => {
    if (!file) return request<KbJob>("POST", "/kb/inbox", input);
    const form = new FormData();
    for (const [k, v] of Object.entries(input)) {
      if (v !== undefined && v !== "") form.set(k, String(v));
    }
    form.set("file", file, file.name);
    return request<KbJob>("POST", "/kb/inbox", form);
  },
  kbJobs: (query: { status?: KbJobStatus; limit?: number } = {}) => request<KbJob[]>("GET", `/kb/jobs${qs(query)}`),
  kbJob: (id: string) => request<KbJob>("GET", `/kb/jobs/${encodeURIComponent(id)}`),
  retryKbJob: (id: string) => request<KbJob>("POST", `/kb/jobs/${encodeURIComponent(id)}/retry`),

  // 对话
  conversations: (limit = 100) => request<ChatConversation[]>("GET", `/chat/conversations${qs({ limit })}`),
  conversation: (id: string) => request<ChatConversationDetail>("GET", `/chat/conversations/${encodeURIComponent(id)}`),
  endConversation: (id: string) =>
    request<ChatConversation>("POST", `/chat/conversations/${encodeURIComponent(id)}/end`),
  chatSend: (input: ChatSendInput, onEvent: (e: ChatStreamEvent) => void, signal?: AbortSignal) =>
    stream("/chat", input, onEvent, signal),
  chatConfirm: (input: ChatConfirmInput, onEvent: (e: ChatStreamEvent) => void, signal?: AbortSignal) =>
    stream("/chat/confirm", input, onEvent, signal),

  /** 导出全部数据，返回原始文本，由调用方触发下载 */
  exportData: async (): Promise<Blob> => {
    const res = await fetch("/api/export", { credentials: "same-origin" });
    if (res.status === 401) onUnauthorized?.();
    if (!res.ok) throw new ApiError(res.status, defaultMessage(res.status));
    return res.blob();
  },
};
