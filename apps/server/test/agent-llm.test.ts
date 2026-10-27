// 流式 + tool use 的 provider 适配：用写死的 SSE 文本，不调真接口。
import { describe, expect, test } from "bun:test";
import { streamLlm, toAnthropicBody, toOpenAiBody, type LlmMessage, type LlmStreamEvent } from "../src/services/llm.ts";
import type { ProviderConfig } from "../src/config.ts";

const anthropic: ProviderConfig = { name: "claude", type: "anthropic", baseUrl: "https://fake.example", apiKey: "k", model: "m" };
const openai: ProviderConfig = { name: "ds", type: "openai", baseUrl: "https://fake.example/v1", apiKey: "k", model: "m" };

const sseText = (events: unknown[], done = false) =>
  events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "");

/** 把 SSE 文本切成小块逐块返回，模拟网络分片 */
function fakeFetch(body: string, opts: { status?: number; chunk?: number; calls?: Array<{ url: string; body: any }> } = {}) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    opts.calls?.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const bytes = new TextEncoder().encode(body);
    const size = opts.chunk ?? 7;
    let i = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (i >= bytes.length) return c.close();
        c.enqueue(bytes.slice(i, (i += size)));
      },
    });
    return new Response(opts.status && opts.status >= 400 ? body : stream, {
      status: opts.status ?? 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
}

async function collect(it: AsyncIterable<LlmStreamEvent>) {
  const out: LlmStreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const history: LlmMessage[] = [
  { role: "user", content: [{ type: "text", text: "记一下跑了 5km" }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "好" },
      { type: "tool_call", id: "t1", name: "add_log", input: { content: "跑步 5km" } },
    ],
  },
  { role: "user", content: [{ type: "tool_result", callId: "t1", output: "已记录" }] },
];

describe("Anthropic 流", () => {
  test("文本增量、input_json_delta 拼成工具参数、usage 和 stop_reason", async () => {
    const body = sseText([
      { type: "message_start", message: { usage: { input_tokens: 120, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "我来" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "记一下" } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "add_log", input: {} } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"content":"跑' } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '步","amount":5}' } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } },
      { type: "message_stop" },
    ]);
    const calls: Array<{ url: string; body: any }> = [];
    const events = await collect(streamLlm(anthropic, { system: "S", messages: history, tools: [] }, fakeFetch(body, { calls })));
    expect(events).toEqual([
      { type: "text", text: "我来" },
      { type: "text", text: "记一下" },
      { type: "tool_call", id: "toolu_1", name: "add_log", input: { content: "跑步", amount: 5 } },
      { type: "stop", reason: "tool_use", usage: { inputTokens: 120, outputTokens: 40 } },
    ]);
    expect(calls[0]!.url).toBe("https://fake.example/v1/messages");
    expect(calls[0]!.body.stream).toBe(true);
  });

  test("没参数的工具（空 partial_json）给空对象", async () => {
    const body = sseText([
      { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t", name: "get_overview", input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } },
      { type: "message_stop" },
    ]);
    const events = await collect(streamLlm(anthropic, { system: "", messages: history }, fakeFetch(body)));
    expect(events[0]).toEqual({ type: "tool_call", id: "t", name: "get_overview", input: {} });
  });

  test("流里的 error 事件和中途断开都抛错", async () => {
    const err = sseText([{ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]);
    await expect(collect(streamLlm(anthropic, { system: "", messages: history }, fakeFetch(err)))).rejects.toThrow("Overloaded");
    const cut = sseText([{ type: "message_start", message: { usage: {} } }]);
    await expect(collect(streamLlm(anthropic, { system: "", messages: history }, fakeFetch(cut)))).rejects.toThrow("中途断开");
  });

  test("HTTP 错误抛出状态码", async () => {
    await expect(
      collect(streamLlm(anthropic, { system: "", messages: history }, fakeFetch('{"error":"bad key"}', { status: 401 }))),
    ).rejects.toThrow("HTTP 401");
  });

  test("请求体：tool_use / tool_result 对应，tools 用 input_schema，去掉 $schema", () => {
    const b = toAnthropicBody(anthropic, {
      system: "S",
      messages: history,
      tools: [{ name: "x", description: "d", inputSchema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: { a: { type: "string" } } } }],
      maxTokens: 100,
    });
    expect(b.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "记一下跑了 5km" }] },
      { role: "assistant", content: [{ type: "text", text: "好" }, { type: "tool_use", id: "t1", name: "add_log", input: { content: "跑步 5km" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "已记录" }] },
    ]);
    expect(b.tools).toEqual([{ name: "x", description: "d", input_schema: { type: "object", properties: { a: { type: "string" } } } }]);
    expect(b.max_tokens).toBe(100);
  });
});

describe("OpenAI 流", () => {
  test("content 增量、tool_calls 按 index 分片拼接、usage、[DONE]", async () => {
    const body = sseText(
      [
        { choices: [{ index: 0, delta: { role: "assistant", content: "" } }] },
        { choices: [{ index: 0, delta: { content: "好的，" } }] },
        { choices: [{ index: 0, delta: { content: "记下来" } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "add_log", arguments: "" } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"content":' } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "list_goals", arguments: "{}" } }] } }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"跑步"}' } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 300, completion_tokens: 25 } },
      ],
      true,
    );
    const calls: Array<{ url: string; body: any }> = [];
    const events = await collect(streamLlm(openai, { system: "S", messages: history }, fakeFetch(body, { calls, chunk: 5 })));
    expect(events).toEqual([
      { type: "text", text: "好的，" },
      { type: "text", text: "记下来" },
      { type: "tool_call", id: "call_a", name: "add_log", input: { content: "跑步" } },
      { type: "tool_call", id: "call_b", name: "list_goals", input: {} },
      { type: "stop", reason: "tool_use", usage: { inputTokens: 300, outputTokens: 25 } },
    ]);
    expect(calls[0]!.url).toBe("https://fake.example/v1/chat/completions");
    expect(calls[0]!.body.stream_options).toEqual({ include_usage: true });
  });

  test("CRLF 换行、普通结束", async () => {
    const body = sseText([{ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] }], true).replace(/\n/g, "\r\n");
    const events = await collect(streamLlm(openai, { system: "", messages: history }, fakeFetch(body)));
    expect(events).toEqual([
      { type: "text", text: "hi" },
      { type: "stop", reason: "end", usage: { inputTokens: 0, outputTokens: 0 } },
    ]);
  });

  test("400 提示 max_tokens 不支持时改用 max_completion_tokens 重发", async () => {
    const ok = sseText([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }], true);
    const bodies: any[] = [];
    let n = 0;
    const f = (async (_u: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (n++ === 0) return new Response("Unsupported parameter: 'max_tokens'", { status: 400 });
      return new Response(ok, { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const events = await collect(streamLlm(openai, { system: "", messages: history, maxTokens: 50 }, f));
    expect(events[0]).toEqual({ type: "text", text: "ok" });
    expect(bodies[1].max_completion_tokens).toBe(50);
    expect(bodies[1].max_tokens).toBeUndefined();
  });

  test("网络错误重试", async () => {
    const ok = sseText([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }], true);
    let n = 0;
    const f = (async () => {
      if (n++ === 0) throw new TypeError("socket hang up");
      return new Response(ok, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const events = await collect(streamLlm(openai, { system: "", messages: history }, f));
    expect(n).toBe(2);
    expect(events[0]).toEqual({ type: "text", text: "ok" });
  });

  test("reasoning_content 攒齐后在 tool_call 前产出，请求体原样传回，Anthropic 丢掉", async () => {
    const body = sseText(
      [
        { choices: [{ delta: { reasoning_content: "先" } }] },
        { choices: [{ delta: { reasoning_content: "查" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "kb_search", arguments: "{}" } }] }, finish_reason: "tool_calls" }] },
      ],
      true,
    );
    const events = await collect(streamLlm(openai, { system: "", messages: history }, fakeFetch(body)));
    expect(events.map((e) => e.type)).toEqual(["reasoning", "tool_call", "stop"]);
    expect(events[0]).toEqual({ type: "reasoning", text: "先查" });

    const msgs: LlmMessage[] = [
      { role: "user", content: [{ type: "text", text: "q" }] },
      { role: "assistant", content: [{ type: "reasoning", text: "先查" }, { type: "tool_call", id: "c1", name: "kb_search", input: {} }] },
      { role: "user", content: [{ type: "tool_result", callId: "c1", output: "无" }] },
    ];
    expect(toOpenAiBody(openai, { system: "S", messages: msgs }).messages[2]).toMatchObject({ role: "assistant", reasoning_content: "先查" });
    expect(JSON.stringify(toAnthropicBody(anthropic, { system: "S", messages: msgs }).messages)).not.toContain("先查");
  });

  test("请求体：system 在最前，tool_calls 带 JSON 字符串参数，结果是 tool 消息", () => {
    const b = toOpenAiBody(openai, {
      system: "S",
      messages: history,
      tools: [{ name: "x", description: "d", inputSchema: { type: "object", properties: {} } }],
    });
    expect(b.messages).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "记一下跑了 5km" },
      {
        role: "assistant",
        content: "好",
        tool_calls: [{ id: "t1", type: "function", function: { name: "add_log", arguments: '{"content":"跑步 5km"}' } }],
      },
      { role: "tool", tool_call_id: "t1", content: "已记录" },
    ]);
    expect(b.tools).toEqual([{ type: "function", function: { name: "x", description: "d", parameters: { type: "object", properties: {} } } }]);
  });
});
