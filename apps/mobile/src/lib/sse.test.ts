import { describe, expect, test } from "bun:test";
import type { ChatConversation, ChatMessage, ChatStreamEvent } from "@life/shared";
import { ApiError } from "./api.ts";
import { chatReducer, initialChatState, pendingCalls, stateFromDetail, type ChatViewState } from "./chatState.ts";
import { streamChat, type StreamFetch } from "./sse.ts";

const cfg = { baseUrl: "https://life.example", token: "t" };
const enc = new TextEncoder();

/** 把字符串按给定切分点分块，模拟网络分包 */
function streamOf(chunks: string[], opts: { failAfter?: number } = {}) {
  let i = 0;
  return {
    getReader: () => ({
      read: async () => {
        if (opts.failAfter !== undefined && i >= opts.failAfter) throw new Error("socket closed");
        if (i >= chunks.length) return { done: true };
        return { done: false, value: enc.encode(chunks[i++]!) };
      },
    }),
  };
}

function fetchReturning(body: ReturnType<typeof streamOf> | null, status = 200, text = ""): {
  fn: StreamFetch;
  calls: Parameters<StreamFetch>[];
} {
  const calls: Parameters<StreamFetch>[] = [];
  return {
    calls,
    fn: async (...args) => {
      calls.push(args);
      return { ok: status < 300, status, text: async () => text, body };
    },
  };
}

const sse = (e: ChatStreamEvent) => `data: ${JSON.stringify(e)}\n\n`;

const conv: ChatConversation = {
  id: "c1",
  title: "测试",
  status: "active",
  noteId: null,
  machineName: "android",
  createdAt: "2026-10-27T00:00:00Z",
  updatedAt: "2026-10-27T00:00:00Z",
};

describe("streamChat", () => {
  test("POST 带 Bearer 和 JSON，分包也能完整解析事件", async () => {
    const all = sse({ type: "conversation", conversation: conv }) + sse({ type: "text_delta", messageId: "m1", text: "你好，世界" }) + sse({ type: "done" });
    // 在多字节字符中间切开
    const bytes = enc.encode(all);
    const cut = all.indexOf("世") + 1;
    const parts = [all.slice(0, 10), all.slice(10, cut), all.slice(cut)];
    expect(parts.join("")).toBe(all);
    expect(bytes.length).toBeGreaterThan(all.length);
    const f = fetchReturning(streamOf(parts));
    const events: ChatStreamEvent[] = [];
    await streamChat(cfg, "/chat", { message: "hi", clientId: "x" }, { fetch: f.fn, onEvent: (e) => events.push(e) });
    expect(events.map((e) => e.type)).toEqual(["conversation", "text_delta", "done"]);
    expect((events[1] as { text: string }).text).toBe("你好，世界");
    const [url, init] = f.calls[0]!;
    expect(url).toBe("https://life.example/api/chat");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer t");
    expect(JSON.parse(init.body)).toEqual({ message: "hi", clientId: "x" });
  });

  test("多字节字符被拆到两个 chunk 里", async () => {
    const all = enc.encode(sse({ type: "text_delta", messageId: "m", text: "中" }) + sse({ type: "done" }));
    const i = all.indexOf(0xe4); // 「中」的第一个字节
    const body = {
      getReader: () => {
        const chunks = [all.slice(0, i + 1), all.slice(i + 1)];
        let k = 0;
        return { read: async () => (k < chunks.length ? { done: false, value: chunks[k++] } : { done: true }) };
      },
    };
    const events: ChatStreamEvent[] = [];
    await streamChat(cfg, "/chat", { message: "x" }, {
      fetch: async () => ({ ok: true, status: 200, text: async () => "", body }),
      onEvent: (e) => events.push(e),
    });
    expect((events[0] as { text: string }).text).toBe("中");
  });

  test("流没以 done 结束 → 补 error 事件", async () => {
    const f = fetchReturning(streamOf([sse({ type: "assistant_start", messageId: "m1" })]));
    const events: ChatStreamEvent[] = [];
    await streamChat(cfg, "/chat", { message: "x" }, { fetch: f.fn, onEvent: (e) => events.push(e) });
    expect(events.at(-1)?.type).toBe("error");
  });

  test("读流时断线 → error 事件", async () => {
    const f = fetchReturning(streamOf([sse({ type: "assistant_start", messageId: "m1" })], { failAfter: 1 }));
    const events: ChatStreamEvent[] = [];
    await streamChat(cfg, "/chat", { message: "x" }, { fetch: f.fn, onEvent: (e) => events.push(e) });
    expect(events.map((e) => e.type)).toEqual(["assistant_start", "error"]);
  });

  test("非 2xx 抛 ApiError", async () => {
    const f = fetchReturning(null, 409, JSON.stringify({ error: "对话已结束" }));
    const e = await streamChat(cfg, "/chat/confirm", { conversationId: "c", messageId: "m", decisions: [{ callId: "a", approve: true }] }, {
      fetch: f.fn,
      onEvent: () => {},
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe("对话已结束");
    expect(f.calls[0]![0]).toBe("https://life.example/api/chat/confirm");
  });

  test("主动取消时静默返回", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const events: ChatStreamEvent[] = [];
    await streamChat(cfg, "/chat", { message: "x" }, {
      signal: ctrl.signal,
      fetch: async () => {
        throw new Error("aborted");
      },
      onEvent: (e) => events.push(e),
    });
    expect(events).toEqual([]);
  });
});

describe("chatReducer", () => {
  const call = (id: string, status: "awaiting_confirm" | "running" | "done") => ({
    type: "tool_call" as const,
    id,
    name: "create_goal",
    input: { title: "x" },
    status,
    output: null,
  });

  test("一轮完整对话：本地消息被替换，文本增量拼接，工具调用更新", () => {
    let s: ChatViewState = initialChatState;
    s = chatReducer(s, { type: "send", text: "你好", clientId: "k1" });
    expect(s.streaming).toBe(true);
    expect(s.messages[0]!.id).toBe("local-k1");
    const ev = (event: ChatStreamEvent) => (s = chatReducer(s, { type: "event", event }));
    ev({ type: "conversation", conversation: conv });
    const userMsg: ChatMessage = { id: "u1", conversationId: "c1", role: "user", blocks: [{ type: "text", text: "你好" }], provider: null, clientId: "k1", createdAt: "" };
    ev({ type: "user_message", message: userMsg });
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]!.id).toBe("u1");
    ev({ type: "assistant_start", messageId: "a1" });
    ev({ type: "text_delta", messageId: "a1", text: "好" });
    ev({ type: "text_delta", messageId: "a1", text: "的" });
    ev({ type: "tool_call", messageId: "a1", call: { ...call("t1", "running"), name: "list_goals" } });
    ev({ type: "tool_update", messageId: "a1", call: { ...call("t1", "done"), name: "list_goals", output: "3 个目标" } });
    ev({ type: "text_delta", messageId: "a1", text: "完成" });
    const a = s.messages[1]!;
    expect(a.blocks).toEqual([
      { type: "text", text: "好的" },
      { ...call("t1", "done"), name: "list_goals", output: "3 个目标" },
      { type: "text", text: "完成" },
    ]);
    ev({ type: "done" });
    expect(s.streaming).toBe(false);
    expect(s.conversation?.id).toBe("c1");
  });

  test("awaiting_confirm → confirm：被拒的本地标 rejected，继续流", () => {
    let s: ChatViewState = { ...initialChatState, conversation: conv, streaming: true };
    s = chatReducer(s, { type: "event", event: { type: "tool_call", messageId: "a1", call: call("t1", "awaiting_confirm") } });
    s = chatReducer(s, { type: "event", event: { type: "tool_call", messageId: "a1", call: call("t2", "awaiting_confirm") } });
    s = chatReducer(s, { type: "event", event: { type: "awaiting_confirm", messageId: "a1", callIds: ["t1", "t2"] } });
    s = chatReducer(s, { type: "event", event: { type: "done" } });
    expect(pendingCalls(s).map((c) => c.id)).toEqual(["t1", "t2"]);
    s = chatReducer(s, { type: "confirm", decisions: [{ callId: "t1", approve: true }, { callId: "t2", approve: false }] });
    expect(s.pending).toBeNull();
    expect(s.streaming).toBe(true);
    const blocks = s.messages[0]!.blocks as { id: string; status: string }[];
    expect(blocks.map((b) => b.status)).toEqual(["awaiting_confirm", "rejected"]);
  });

  test("stateFromDetail 恢复未确认的调用", () => {
    const msg: ChatMessage = { id: "a1", conversationId: "c1", role: "assistant", blocks: [{ type: "text", text: "要新建目标吗" }, call("t1", "awaiting_confirm")], provider: "claude", clientId: null, createdAt: "" };
    const s = stateFromDetail(conv, [msg]);
    expect(s.pending).toEqual({ messageId: "a1", callIds: ["t1"] });
    expect(stateFromDetail(conv, []).pending).toBeNull();
  });

  test("error 事件结束流并显示错误", () => {
    let s = chatReducer(initialChatState, { type: "send", text: "x", clientId: "k" });
    s = chatReducer(s, { type: "event", event: { type: "error", error: "模型超时" } });
    expect(s.streaming).toBe(false);
    expect(s.error).toBe("模型超时");
  });
});
