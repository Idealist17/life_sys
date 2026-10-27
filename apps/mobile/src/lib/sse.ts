// 对话的 SSE：POST /api/chat、/api/chat/confirm 返回 text/event-stream。
// 手机上用 expo/fetch（支持 ReadableStream），这里只要求 fetch 返回的 body 能 getReader()，便于测试。
import {
  createSseParser,
  parseChatEvent,
  type ChatConfirmInput,
  type ChatSendInput,
  type ChatStreamEvent,
} from "@life/shared";
import { ApiError, NetworkError, type ApiConfig } from "./api.ts";

interface StreamResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): Promise<void> } } | null;
}

export type StreamFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<StreamResponse>;

export interface StreamOptions {
  fetch: StreamFetch;
  signal?: AbortSignal;
  onEvent: (e: ChatStreamEvent) => void;
}

/**
 * 发请求并把每个 ChatStreamEvent 交给 onEvent。
 * 流在 done/error 之前断开时补一个 error 事件，界面总能结束「生成中」状态。
 * 非 2xx 抛 ApiError，连不上抛 NetworkError；用户主动取消时静默返回。
 */
export async function streamChat(
  cfg: ApiConfig,
  path: "/chat" | "/chat/confirm",
  input: ChatSendInput | ChatConfirmInput,
  opts: StreamOptions,
): Promise<void> {
  let res: StreamResponse;
  try {
    res = await opts.fetch(`${cfg.baseUrl}/api${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(input),
      signal: opts.signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) return;
    throw new NetworkError(e instanceof Error ? e.message : String(e));
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let msg = `HTTP ${res.status}`;
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? msg;
    } catch {
      /* 不是 JSON */
    }
    throw new ApiError(res.status, msg);
  }
  if (!res.body) throw new NetworkError("服务器没有返回流");

  let finished = false;
  const parser = createSseParser((data) => {
    const ev = parseChatEvent(data);
    if (!ev) return;
    if (ev.type === "done" || ev.type === "error") finished = true;
    opts.onEvent(ev);
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (e) {
    if (opts.signal?.aborted) return;
    if (!finished) opts.onEvent({ type: "error", error: `连接中断：${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  if (!finished && !opts.signal?.aborted) {
    opts.onEvent({ type: "error", error: "连接提前结束，已保存的内容下拉刷新可见" });
  }
}
