// 服务器端 agent 的 tool use 循环：对话和消化共用。
// 流式拿文本 → 收工具调用 → 需要确认的暂停 → 其余执行、结果喂回 → 直到模型不再调工具。
import type { ChatBlock } from "@life/shared";
import type { ProviderConfig } from "../config.ts";
import type { AgentTool } from "./agent-tools.ts";
import type { LlmClient, LlmContent, LlmMessage, LlmTool } from "./llm.ts";

export type ToolCallBlock = Extract<ChatBlock, { type: "tool_call" }>;

/** 每轮（一条用户消息或一次确认之后）最多执行的工具调用次数 */
export const MAX_TOOL_CALLS = 20;
/** 每次模型调用的输出上限（对话）。思考模式下推理内容也算在里面 */
export const MAX_OUTPUT_TOKENS = 8192;
/** 一轮里输入 + 输出 token 合计上限，防止失控烧钱 */
export const MAX_ROUND_TOKENS = 400_000;
/** 单个工具结果喂回模型的最大字数 */
const MAX_TOOL_OUTPUT = 30_000;

export interface ToolResultText {
  text: string;
  isError: boolean;
}

export interface ToolSet {
  defs: LlmTool[];
  call(name: string, input: Record<string, unknown>): Promise<ToolResultText>;
}

/** 合并 MCP 工具和本地工具。本地工具同名时优先 */
export function makeToolSet(local: AgentTool[], remote?: { defs: LlmTool[]; call: ToolSet["call"] }): ToolSet {
  const byName = new Map(local.map((t) => [t.def.name, t]));
  const remoteDefs = (remote?.defs ?? []).filter((d) => !byName.has(d.name));
  return {
    defs: [...remoteDefs, ...local.map((t) => t.def)],
    async call(name, input) {
      const t = byName.get(name);
      if (t) {
        try {
          return { text: await t.run(input), isError: false };
        } catch (err) {
          return { text: `出错：${err instanceof Error ? err.message : String(err)}`, isError: true };
        }
      }
      if (remote && remoteDefs.some((d) => d.name === name)) return remote.call(name, input);
      return { text: `出错：没有工具 ${name}`, isError: true };
    },
  };
}

/** 历史里工具调用状态对应给模型看的结果 */
function resultOf(b: ToolCallBlock): { output: string; isError: boolean } {
  switch (b.status) {
    case "done":
      return { output: b.output ?? "", isError: false };
    case "rejected":
      return { output: b.output ?? "用户拒绝", isError: true };
    case "error":
      return { output: b.output ?? "出错", isError: true };
    default:
      // 不该出现在喂回的历史里（awaiting_confirm / running 在进入循环前已结清）
      return { output: b.output ?? "未执行", isError: true };
  }
}

/**
 * 把一条 assistant 消息的块转成模型消息：文本和工具调用归 assistant，
 * 工具结果紧跟在后面的 user 消息里。工具调用后面又有文本时开始新的一轮 assistant。
 */
export function blocksToMessages(blocks: ChatBlock[]): LlmMessage[] {
  const out: LlmMessage[] = [];
  let assistant: LlmContent[] = [];
  let results: LlmContent[] = [];
  const flush = () => {
    if (assistant.length) out.push({ role: "assistant", content: assistant });
    if (results.length) out.push({ role: "user", content: results });
    assistant = [];
    results = [];
  };
  for (const b of blocks) {
    // 带 reasoning 的块是新一次模型调用的开头：上一次调用的工具结果先收尾，推理内容跟着它的 assistant 消息走
    if (results.length && (b.type === "text" || b.reasoning !== undefined)) flush();
    if (b.reasoning !== undefined) assistant.push({ type: "reasoning", text: b.reasoning });
    if (b.type === "text") {
      assistant.push({ type: "text", text: b.text });
    } else {
      assistant.push({ type: "tool_call", id: b.id, name: b.name, input: b.input });
      const r = resultOf(b);
      results.push({ type: "tool_result", callId: b.id, output: r.output, isError: r.isError });
    }
  }
  flush();
  return out;
}

export interface LoopHooks {
  onText?(text: string): void;
  /** 新的工具调用块出现（状态 running 或 awaiting_confirm） */
  onToolCall?(call: ToolCallBlock): void;
  /** 工具调用状态变化 */
  onToolUpdate?(call: ToolCallBlock): void;
  /** 块有变化，适合持久化 */
  onCheckpoint?(): void;
}

export interface LoopOptions {
  llm: LlmClient;
  provider: ProviderConfig;
  system: string;
  /** 之前的消息（不含本轮 assistant 块） */
  history: LlmMessage[];
  /** 本轮 assistant 的块；循环里原地追加和修改 */
  blocks: ChatBlock[];
  tools: ToolSet;
  /** 返回 true 的调用不执行，等用户确认 */
  needsConfirm?: (name: string, input: Record<string, unknown>) => boolean;
  hooks?: LoopHooks;
  maxToolCalls?: number;
  /** 每次模型调用的输出上限，默认 MAX_OUTPUT_TOKENS */
  maxOutputTokens?: number;
}

export type LoopResult =
  | { status: "done" }
  | { status: "awaiting_confirm"; callIds: string[] }
  /** 工具调用次数或 token 用完，强制停下 */
  | { status: "limit"; reason: string };

export async function executeCall(tools: ToolSet, b: ToolCallBlock, hooks?: LoopHooks) {
  // 新调用一出现就是 running（已经发过 tool_call）；确认后执行的才需要再发一次状态
  if (b.status !== "running") {
    b.status = "running";
    b.output = null;
    hooks?.onToolUpdate?.(b);
  }
  let r: ToolResultText;
  try {
    r = await tools.call(b.name, b.input);
  } catch (err) {
    r = { text: `出错：${err instanceof Error ? err.message : String(err)}`, isError: true };
  }
  const text = r.text.length > MAX_TOOL_OUTPUT ? `${r.text.slice(0, MAX_TOOL_OUTPUT)}\n……（结果太长，已截断，共 ${r.text.length} 字）` : r.text;
  b.status = r.isError ? "error" : "done";
  b.output = text;
  hooks?.onToolUpdate?.(b);
}

export async function runAgentLoop(o: LoopOptions): Promise<LoopResult> {
  const max = o.maxToolCalls ?? MAX_TOOL_CALLS;
  const maxOutput = o.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
  const hooks = o.hooks ?? {};
  const usedIds = new Set(o.blocks.flatMap((b) => (b.type === "tool_call" ? [b.id] : [])));
  for (const m of o.history) for (const c of m.content) if (c.type === "tool_call") usedIds.add(c.id);
  let executed = 0;
  let tokens = 0;
  let limitHit: string | null = null;

  for (;;) {
    const calls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];
    let textBlock: Extract<ChatBlock, { type: "text" }> | null = null;
    let reasoning: string | undefined;
    let stop: string | undefined;
    const stream = o.llm.stream(o.provider, {
      system: o.system,
      messages: [...o.history, ...blocksToMessages(o.blocks)],
      tools: o.tools.defs,
      maxTokens: maxOutput,
    });
    for await (const ev of stream) {
      if (ev.type === "text") {
        if (!textBlock) {
          textBlock = { type: "text", text: "" };
          o.blocks.push(textBlock);
        }
        textBlock.text += ev.text;
        hooks.onText?.(ev.text);
      } else if (ev.type === "tool_call") {
        calls.push(ev);
      } else if (ev.type === "reasoning") {
        reasoning = ev.text;
      } else {
        tokens += ev.usage.inputTokens + ev.usage.outputTokens;
        stop = ev.reason;
      }
    }
    if (textBlock && reasoning !== undefined) textBlock.reasoning = reasoning;
    if (textBlock) hooks.onCheckpoint?.();
    // 输出被 max_tokens 截断且没产出工具调用（思考模式的推理也算输出）：不能当作正常结束
    if (!calls.length && stop === "max_tokens") return { status: "limit", reason: `模型输出超过 ${maxOutput} token 被截断` };
    if (!calls.length) return limitHit ? { status: "limit", reason: limitHit } : { status: "done" };

    const awaiting: string[] = [];
    const toRun: ToolCallBlock[] = [];
    for (const c of calls) {
      let id = c.id;
      for (let i = 2; !id || usedIds.has(id); i++) id = `${c.id || "call"}_${i}`;
      usedIds.add(id);
      const b: ToolCallBlock = { type: "tool_call", id, name: c.name, input: c.input, status: "running", output: null };
      // 没有文本块时推理内容记在这次调用的第一个工具调用上
      if (!textBlock && reasoning !== undefined && calls[0] === c) b.reasoning = reasoning;
      o.blocks.push(b);
      if (limitHit) {
        b.status = "error";
        b.output = `出错：${limitHit}，本轮不再执行工具，请直接回复用户`;
      } else if (o.needsConfirm?.(c.name, c.input)) {
        b.status = "awaiting_confirm";
        awaiting.push(id);
      } else {
        toRun.push(b);
      }
      hooks.onToolCall?.(b);
    }
    hooks.onCheckpoint?.();
    // 上一次已经告诉模型到上限了它还在调工具：停
    if (limitHit) return { status: "limit", reason: limitHit };

    for (const b of toRun) {
      if (executed >= max) {
        b.status = "error";
        b.output = `出错：本轮工具调用已达上限 ${max} 次，请直接回复用户`;
        hooks.onToolUpdate?.(b);
        continue;
      }
      executed++;
      await executeCall(o.tools, b, hooks);
      hooks.onCheckpoint?.();
    }
    if (awaiting.length) return { status: "awaiting_confirm", callIds: awaiting };

    // 到上限后再给模型一次机会用文字收尾；它再调工具就直接停
    if (executed >= max) limitHit = `本轮工具调用已达上限 ${max} 次`;
    else if (tokens >= MAX_ROUND_TOKENS) limitHit = `本轮 token 用量已达上限 ${MAX_ROUND_TOKENS}`;
  }
}
