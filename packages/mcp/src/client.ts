// 访问 life_sys 服务器的最小 HTTP 客户端
import type { McpConfig } from "./config.ts";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export interface ApiClient {
  get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body: unknown): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
}

export function createClient(cfg: McpConfig, fetchImpl: typeof fetch = fetch): ApiClient {
  async function request<T>(method: string, path: string, body?: unknown, retry = false): Promise<T> {
    if (!cfg.token) {
      throw new ApiError(0, "没有配置 token。设置环境变量 LIFE_TOKEN，或写入 ~/.config/life_sys/config.json 的 token 字段");
    }
    let res: Response;
    try {
      res = await fetchImpl(cfg.serverUrl + path, {
        method,
        headers: {
          authorization: `Bearer ${cfg.token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      // 网络错误重试一次（仅幂等请求）
      if (retry) return request(method, path, body, false);
      throw new ApiError(0, `连不上服务器 ${cfg.serverUrl}：${(e as Error).message}`);
    }
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const err = (data ?? {}) as { error?: string; details?: unknown };
      const hint = res.status === 401 ? "（token 无效或已被吊销）" : "";
      throw new ApiError(res.status, `${res.status} ${err.error ?? res.statusText}${hint}`, err.details);
    }
    return data as T;
  }

  return {
    get(path, query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") qs.set(k, String(v));
      const s = qs.toString();
      return request("GET", s ? `${path}?${s}` : path, undefined, true);
    },
    // 只有带 clientId 的 POST 才能安全重试（服务器去重）；adjust 之类的增量操作不重试
    post: (path, body) =>
      request("POST", path, body ?? {}, typeof body === "object" && body !== null && "clientId" in body),
    patch: (path, body) => request("PATCH", path, body, true),
    put: (path, body) => request("PUT", path, body, true),
  };
}
