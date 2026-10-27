// 类型化的 REST 客户端。路由契约见 packages/shared/src/api.ts。
// 不依赖 React Native：fetch 由调用方注入，方便 bun test。
import type {
  ChatConversation,
  ChatConversationDetail,
  CreateLogInput,
  JournalEntry,
  JournalInput,
  KbFile,
  KbJob,
  KbJobStatus,
  KbSearchHit,
  KbTree,
  LogEntry,
  Me,
  Overview,
} from "@life/shared";

/** 连不上服务器（离线、超时、DNS） */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NetworkError";
  }
}

/** 服务器返回了非 2xx */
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

/** 这个错误值得稍后重试（离线、超时、5xx、429） */
export function isRetryable(e: unknown): boolean {
  if (e instanceof NetworkError) return true;
  if (e instanceof ApiError) return e.status >= 500 || e.status === 429 || e.status === 408;
  return false;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "token 无效或已吊销，请到设置里重新填写";
    return e.message;
  }
  if (e instanceof NetworkError) return `连不上服务器：${e.message}`;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** 去掉末尾斜杠，校验协议。不合法返回 null */
export function normalizeBaseUrl(input: string): string | null {
  const s = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(s)) return null;
  try {
    new URL(s);
  } catch {
    return null;
  }
  return s;
}

export interface ApiConfig {
  baseUrl: string;
  token: string;
}

/** multipart 里的文件：React Native 的 FormData 认 { uri, name, type } */
export interface UploadFile {
  uri: string;
  name: string;
  type: string;
}

export interface KbInboxRequest {
  title?: string;
  text?: string;
  url?: string;
  digest: boolean;
  clientId: string;
  file?: UploadFile;
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function qs(query?: Query): string {
  if (!query) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  fetch?: FetchLike;
  /** 普通请求超时（毫秒），默认 20 秒；上传 60 秒 */
  timeoutMs?: number;
  /** 构造 multipart 用；测试里可以换掉 */
  makeFormData?: () => FormData;
}

const DEFAULT_TIMEOUT = 20_000;
const UPLOAD_TIMEOUT = 60_000;

export function createApi(cfg: ApiConfig, opts: ClientOptions = {}) {
  const doFetch: FetchLike = opts.fetch ?? ((i, init) => fetch(i, init));
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT;
  const makeFormData = opts.makeFormData ?? (() => new FormData());
  const authHeader = { Authorization: `Bearer ${cfg.token}` };

  async function request<T>(
    method: string,
    path: string,
    body?: { json: unknown } | { form: FormData },
    timeoutMs = timeout,
  ): Promise<T> {
    const headers: Record<string, string> = { ...authHeader, Accept: "application/json" };
    let payload: BodyInit | undefined;
    if (body && "json" in body) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body.json);
    } else if (body && "form" in body) {
      // 不手动设 Content-Type，让运行时带上 boundary
      payload = body.form;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(`${cfg.baseUrl}/api${path}`, { method, headers, body: payload, signal: ctrl.signal });
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      throw new NetworkError(aborted ? "请求超时" : e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => "");
    let data: unknown = undefined;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
    }
    if (!res.ok) {
      const err = data as { error?: string; details?: unknown } | undefined;
      throw new ApiError(res.status, err?.error ?? `HTTP ${res.status}`, err?.details);
    }
    return data as T;
  }

  const get = <T>(path: string) => request<T>("GET", path);
  const post = <T>(path: string, json?: unknown) =>
    request<T>("POST", path, json === undefined ? undefined : { json });

  return {
    config: cfg,
    authHeader,

    me: () => get<Me>("/me"),
    overview: () => get<Overview>("/overview"),
    createLog: (input: CreateLogInput) => post<LogEntry>("/logs", input),
    journal: (q: { from?: string; to?: string; limit?: number } = {}) => get<JournalEntry[]>(`/journal${qs(q)}`),
    createJournal: (input: JournalInput) => post<JournalEntry>("/journal", input),

    kbTree: () => get<KbTree>("/kb/tree"),
    kbFile: (path: string) => get<KbFile>(`/kb/file${qs({ path })}`),
    kbSearch: (q: string, limit = 30) => get<KbSearchHit[]>(`/kb/search${qs({ q, limit })}`),
    kbSync: () => post<KbTree>("/kb/sync"),
    kbJobs: (q: { status?: KbJobStatus; limit?: number } = {}) => get<KbJob[]>(`/kb/jobs${qs(q)}`),
    kbJob: (id: string) => get<KbJob>(`/kb/jobs/${encodeURIComponent(id)}`),
    kbRetryJob: (id: string) => post<KbJob>(`/kb/jobs/${encodeURIComponent(id)}/retry`),
    /** 有文件走 multipart，否则 JSON。multipart 里布尔值写成 "true"/"false" */
    kbInbox: (req: KbInboxRequest) => {
      if (!req.file) {
        const { file: _f, ...json } = req;
        return post<KbJob>("/kb/inbox", json);
      }
      const form = makeFormData();
      if (req.title) form.append("title", req.title);
      if (req.text) form.append("text", req.text);
      if (req.url) form.append("url", req.url);
      form.append("digest", req.digest ? "true" : "false");
      form.append("clientId", req.clientId);
      // RN 的 FormData 接受 { uri, name, type }；类型上不是 Blob，所以断言
      form.append("file", req.file as unknown as Blob);
      return request<KbJob>("POST", "/kb/inbox", { form }, UPLOAD_TIMEOUT);
    },
    /** 图片等附件的地址；加载时要带 authHeader */
    kbAssetUrl: (path: string) => `${cfg.baseUrl}/api/kb/asset${qs({ path })}`,

    conversations: (limit = 50) => get<ChatConversation[]>(`/chat/conversations${qs({ limit })}`),
    conversation: (id: string) => get<ChatConversationDetail>(`/chat/conversations/${encodeURIComponent(id)}`),
    endConversation: (id: string) => post<ChatConversation>(`/chat/conversations/${encodeURIComponent(id)}/end`),
  };
}

export type Api = ReturnType<typeof createApi>;
