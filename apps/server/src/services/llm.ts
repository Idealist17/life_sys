// 服务器端 LLM：直接 fetch，不引 SDK。测试里用假实现替换 LlmClient。
import type { z } from "zod";
import { createSseParser } from "@life/shared";
import type { ProviderConfig } from "../config.ts";

export interface LlmRequest {
  system: string;
  user: string;
}

// ---------- tool use + 流式：和 provider 无关的消息格式 ----------

export type LlmContent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; callId: string; output: string; isError?: boolean }
  /** 思考模式的推理内容（DeepSeek 的 reasoning_content）。带工具的请求必须原样传回，否则 400；Anthropic 请求里丢掉 */
  | { type: "reasoning"; text: string };

/** user 消息放 text / tool_result，assistant 消息放 text / tool_call */
export interface LlmMessage {
  role: "user" | "assistant";
  content: LlmContent[];
}

export interface LlmTool {
  name: string;
  description: string;
  /** JSON Schema（type: object） */
  inputSchema: Record<string, unknown>;
}

export interface LlmStreamRequest {
  system: string;
  messages: LlmMessage[];
  tools?: LlmTool[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export type LlmStopReason = "end" | "tool_use" | "max_tokens" | "other";

export type LlmStreamEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  /** 本次调用的完整推理内容，在 tool_call 和 stop 之前产出一次（只有返回 reasoning_content 的渠道才有） */
  | { type: "reasoning"; text: string }
  | { type: "stop"; reason: LlmStopReason; usage: LlmUsage };

export interface LlmClient {
  /** 返回模型的原始文本输出 */
  complete(provider: ProviderConfig, req: LlmRequest): Promise<string>;
  /** 流式 + tool use。工具调用在参数收齐后整条产出；最后一个事件是 stop */
  stream(provider: ProviderConfig, req: LlmStreamRequest): AsyncIterable<LlmStreamEvent>;
}

const TIMEOUT_MS = 60_000;
/** 流式：两次收到数据之间最长等待（不是整轮总时长） */
const STREAM_IDLE_MS = 120_000;
const DEFAULT_MAX_TOKENS = 4096;

/** 连接、TLS 握手这类网络错误重试的次数。HTTP 错误和超时不重试 */
const NETWORK_RETRIES = 2;

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  let res: Response | undefined;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      if (timedOut || attempt >= NETWORK_RETRIES) throw err;
      await Bun.sleep(500 * (attempt + 1));
    }
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`响应不是 JSON：${text.slice(0, 200)}`);
  }
}

export const fetchLlm: LlmClient = {
  async complete(p, req) {
    if (p.type === "openai") {
      const base = p.baseUrl.replace(/\/+$/, "");
      const data = (await postJson(
        `${base}/chat/completions`,
        { authorization: `Bearer ${p.apiKey}` },
        {
          model: p.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          response_format: { type: "json_object" },
          temperature: 0.3,
        },
      )) as { choices?: Array<{ message?: { content?: string | null } }> };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new Error("响应里没有 choices[0].message.content");
      return content;
    }
    const base = (p.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
    const data = (await postJson(
      `${base}/v1/messages`,
      { "x-api-key": p.apiKey, "anthropic-version": "2023-06-01" },
      {
        model: p.model,
        max_tokens: 2048,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
      },
    )) as { content?: Array<{ type: string; text?: string }> };
    const text = (data.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
    if (!text) throw new Error("响应里没有文本内容");
    return text;
  },
  stream: (p, req) => streamLlm(p, req),
};

// ---------- 流式实现 ----------

export class LlmHttpError extends Error {
  constructor(
    public status: number,
    public body: string,
  ) {
    super(`HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

/** 合并相邻同角色消息、去掉空文本和空消息（Anthropic 不接受空 text 块） */
export function normalizeMessages(messages: LlmMessage[]): LlmMessage[] {
  const out: LlmMessage[] = [];
  for (const m of messages) {
    const content = m.content.filter((c) => c.type !== "text" || c.text.trim() !== "");
    if (!content.length) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content = [...last.content, ...content];
    else out.push({ role: m.role, content: [...content] });
  }
  return out;
}

/** MCP 给的 JSON Schema 去掉 $schema，保证是 object */
function cleanSchema(s: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _, ...rest } = s;
  return { type: "object", properties: {}, ...rest };
}

export function toAnthropicBody(p: ProviderConfig, req: LlmStreamRequest) {
  const withoutReasoning = req.messages.map((m) => ({ role: m.role, content: m.content.filter((c) => c.type !== "reasoning") }));
  const messages = normalizeMessages(withoutReasoning).map((m) => ({
    role: m.role,
    // tool_result 必须排在 user 消息最前面
    content: [...m.content]
      .sort((a, b) => Number(b.type === "tool_result") - Number(a.type === "tool_result"))
      .flatMap((c): Array<Record<string, unknown>> =>
        c.type === "text"
          ? [{ type: "text", text: c.text }]
          : c.type === "tool_call"
            ? [{ type: "tool_use", id: c.id, name: c.name, input: c.input }]
            : c.type === "tool_result"
              ? [{ type: "tool_result", tool_use_id: c.callId, content: c.output || "（空）", ...(c.isError ? { is_error: true } : {}) }]
              : [],
      ),
  }));
  return {
    model: p.model,
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    system: req.system,
    messages,
    ...(req.tools?.length
      ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: cleanSchema(t.inputSchema) })) }
      : {}),
    stream: true,
  };
}

export function toOpenAiBody(p: ProviderConfig, req: LlmStreamRequest) {
  const messages: Array<Record<string, unknown>> = [{ role: "system", content: req.system }];
  for (const m of normalizeMessages(req.messages)) {
    const text = m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n\n");
    if (m.role === "assistant") {
      const calls = m.content.flatMap((c) => (c.type === "tool_call" ? [c] : []));
      const reasoning = m.content.flatMap((c) => (c.type === "reasoning" ? [c.text] : []));
      messages.push({
        role: "assistant",
        content: text || null,
        ...(reasoning.length ? { reasoning_content: reasoning.join("\n\n") } : {}),
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => ({
                id: c.id,
                type: "function",
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
      continue;
    }
    // 工具结果是独立的 tool 消息，要紧跟在 assistant 的 tool_calls 后面
    for (const c of m.content) {
      if (c.type === "tool_result") messages.push({ role: "tool", tool_call_id: c.callId, content: c.output || "（空）" });
    }
    if (text) messages.push({ role: "user", content: text });
  }
  return {
    model: p.model,
    messages,
    ...(req.tools?.length
      ? {
          tools: req.tools.map((t) => ({
            type: "function",
            function: { name: t.name, description: t.description, parameters: cleanSchema(t.inputSchema) },
          })),
        }
      : {}),
    max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
    stream: true,
    stream_options: { include_usage: true },
  };
}

/** 工具参数 JSON；解析失败或不是对象时给空对象，让工具自己的校验报错给模型 */
function parseToolInput(json: string, fallback?: unknown): Record<string, unknown> {
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!json.trim()) return isObj(fallback) ? fallback : {};
  try {
    const v = JSON.parse(json);
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

/** 把响应体按 SSE 拆成一个个 data 字段；每收到一块数据调一次 touch（续空闲计时） */
async function* sseData(res: Response, touch: () => void): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const queue: string[] = [];
  const parser = createSseParser((d) => queue.push(d));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      touch();
      parser.push(decoder.decode(value, { stream: true }));
      while (queue.length) yield queue.shift()!;
    }
    parser.push(decoder.decode());
    parser.end();
    while (queue.length) yield queue.shift()!;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const anthropicStop = (r: string): LlmStopReason =>
  r === "end_turn" || r === "stop_sequence" ? "end" : r === "tool_use" ? "tool_use" : r === "max_tokens" ? "max_tokens" : "other";

const openAiStop = (r: string): LlmStopReason =>
  r === "stop" ? "end" : r === "tool_calls" || r === "function_call" ? "tool_use" : r === "length" ? "max_tokens" : "other";

/** Anthropic Messages 流：text_delta 直接吐，tool_use 的 input_json_delta 攒齐后整条吐 */
export async function* parseAnthropicStream(data: AsyncIterable<string>): AsyncGenerator<LlmStreamEvent> {
  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  let reason: LlmStopReason | null = null;
  const tools = new Map<number, { id: string; name: string; json: string; initial: unknown }>();
  for await (const raw of data) {
    let ev: any;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.type === "message_start") {
      usage.inputTokens = ev.message?.usage?.input_tokens ?? 0;
      usage.outputTokens = ev.message?.usage?.output_tokens ?? 0;
    } else if (ev.type === "content_block_start") {
      const b = ev.content_block;
      if (b?.type === "tool_use") tools.set(ev.index, { id: b.id, name: b.name, json: "", initial: b.input });
      else if (b?.type === "text" && b.text) yield { type: "text", text: b.text };
    } else if (ev.type === "content_block_delta") {
      const d = ev.delta;
      if (d?.type === "text_delta" && d.text) yield { type: "text", text: d.text };
      else if (d?.type === "input_json_delta") {
        const t = tools.get(ev.index);
        if (t) t.json += d.partial_json ?? "";
      }
    } else if (ev.type === "content_block_stop") {
      const t = tools.get(ev.index);
      if (t) {
        tools.delete(ev.index);
        yield { type: "tool_call", id: t.id, name: t.name, input: parseToolInput(t.json, t.initial) };
      }
    } else if (ev.type === "message_delta") {
      if (ev.delta?.stop_reason) reason = anthropicStop(ev.delta.stop_reason);
      if (typeof ev.usage?.input_tokens === "number") usage.inputTokens = ev.usage.input_tokens;
      if (typeof ev.usage?.output_tokens === "number") usage.outputTokens = ev.usage.output_tokens;
    } else if (ev.type === "message_stop") {
      reason ??= "end";
      break;
    } else if (ev.type === "error") {
      throw new Error(`模型流式输出出错：${ev.error?.message ?? JSON.stringify(ev.error)}`);
    }
  }
  if (reason === null) throw new Error("模型流式响应中途断开");
  yield { type: "stop", reason, usage };
}

/** OpenAI chat completions 流：tool_calls 按 index 分片到达，流结束后整条吐 */
export async function* parseOpenAiStream(data: AsyncIterable<string>): AsyncGenerator<LlmStreamEvent> {
  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  let reason: LlmStopReason | null = null;
  let finished = false;
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let reasoning: string | null = null;
  for await (const raw of data) {
    if (raw.trim() === "[DONE]") {
      finished = true;
      break;
    }
    let ev: any;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.error) throw new Error(`模型流式输出出错：${ev.error.message ?? JSON.stringify(ev.error)}`);
    if (ev.usage) {
      if (typeof ev.usage.prompt_tokens === "number") usage.inputTokens = ev.usage.prompt_tokens;
      if (typeof ev.usage.completion_tokens === "number") usage.outputTokens = ev.usage.completion_tokens;
    }
    for (const ch of ev.choices ?? []) {
      const d = ch.delta ?? {};
      if (typeof d.reasoning_content === "string") reasoning = (reasoning ?? "") + d.reasoning_content;
      if (typeof d.content === "string" && d.content) yield { type: "text", text: d.content };
      for (const tc of d.tool_calls ?? []) {
        // 个别兼容渠道不给 index：有 id 的算新调用，没有的接到上一条
        const idx = typeof tc.index === "number" ? tc.index : tc.id ? calls.size : Math.max(calls.size - 1, 0);
        let c = calls.get(idx);
        if (!c) calls.set(idx, (c = { id: "", name: "", args: "" }));
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name ||= tc.function.name;
        if (typeof tc.function?.arguments === "string") c.args += tc.function.arguments;
      }
      if (ch.finish_reason) reason = openAiStop(ch.finish_reason);
    }
  }
  if (!finished && reason === null) throw new Error("模型流式响应中途断开");
  if (reasoning !== null) yield { type: "reasoning", text: reasoning };
  for (const [i, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!c.name) continue;
    yield { type: "tool_call", id: c.id || `call_${i}`, name: c.name, input: parseToolInput(c.args) };
  }
  yield { type: "stop", reason: reason ?? "end", usage };
}

async function postStream(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", ...headers },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal.aborted || attempt >= NETWORK_RETRIES) throw err;
      await Bun.sleep(500 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new LlmHttpError(res.status, await res.text().catch(() => ""));
    if (!res.body) throw new Error("模型响应没有正文");
    if ((res.headers.get("content-type") ?? "").includes("application/json")) {
      throw new Error(`模型没有返回流式响应：${(await res.text()).slice(0, 200)}`);
    }
    return res;
  }
}

/** 流式调用一次模型。网络错误重试；两次数据之间超过 STREAM_IDLE_MS 就中止 */
export async function* streamLlm(
  p: ProviderConfig,
  req: LlmStreamRequest,
  fetchImpl: typeof fetch = fetch,
): AsyncGenerator<LlmStreamEvent> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(new DOMException(`模型 ${STREAM_IDLE_MS / 1000} 秒没有输出`, "TimeoutError")), STREAM_IDLE_MS);
  };
  const signal = req.signal ? AbortSignal.any([ac.signal, req.signal]) : ac.signal;
  touch();
  try {
    if (p.type === "openai") {
      const url = `${p.baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const headers = { authorization: `Bearer ${p.apiKey}` };
      const body = toOpenAiBody(p, req);
      let res: Response;
      try {
        res = await postStream(fetchImpl, url, headers, body, signal);
      } catch (err) {
        // 新一些的 OpenAI 模型不认 max_tokens，要 max_completion_tokens
        if (!(err instanceof LlmHttpError && err.status === 400 && /max_tokens/.test(err.body))) throw err;
        const { max_tokens, ...rest } = body;
        res = await postStream(fetchImpl, url, headers, { ...rest, max_completion_tokens: max_tokens }, signal);
      }
      yield* parseOpenAiStream(sseData(res, touch));
    } else {
      const base = (p.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
      const res = await postStream(
        fetchImpl,
        `${base}/v1/messages`,
        { "x-api-key": p.apiKey, "anthropic-version": "2023-06-01" },
        toAnthropicBody(p, req),
        signal,
      );
      yield* parseAnthropicStream(sseData(res, touch));
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 从模型输出里抠出 JSON：去掉 ``` 围栏，取第一个 { 到最后一个 } */
export function extractJson(text: string): unknown {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("模型输出里找不到 JSON 对象");
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    throw new Error("模型输出的 JSON 解析失败");
  }
}

export async function completeJson<T extends z.ZodType>(
  llm: LlmClient,
  provider: ProviderConfig,
  req: LlmRequest,
  schema: T,
): Promise<z.output<T>> {
  const raw = await llm.complete(provider, req);
  const parsed = schema.safeParse(extractJson(raw));
  if (!parsed.success) {
    throw new Error(`模型输出不符合格式：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
