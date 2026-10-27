// 服务器端 agent 对话：一轮 = 一条用户消息（或一次确认）之后，模型流式回复并调用工具直到停下。
// 对话和消息存在 chat_conversations / chat_messages，块（ChatBlock）就是模型消息原文。
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  needsConfirm,
  type ChatBlock,
  type ChatConversation,
  type ChatMessage,
  type ChatStreamEvent,
} from "@life/shared";
import { nowIso, todayOf, type Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { getBridge, type AgentBridge } from "./agent-bridge.ts";
import { blocksToMessages, executeCall, makeToolSet, runAgentLoop, type ToolCallBlock, type ToolSet } from "./agent-loop.ts";
import { chatProvider, digestProvider, vaultRules, wikiIndex } from "./agent-prompt.ts";
import { kbReadTools, kbWriteTools } from "./agent-tools.ts";
import { completeJson, type LlmMessage } from "./llm.ts";
import { machineNames } from "./mappers.ts";

const C = schema.chatConversations;
const M = schema.chatMessages;

type ConversationRow = typeof C.$inferSelect;
type MessageRow = typeof M.$inferSelect;
export type Emit = (ev: ChatStreamEvent) => void;

/** 多久没消息算对话结束 */
export const IDLE_MS = 30 * 60_000;

// ---------- 映射 ----------

export function toConversation(row: ConversationRow, names: Map<string, string>): ChatConversation {
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    noteId: row.noteId,
    machineName: names.get(row.machineId) ?? "?",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toChatMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    blocks: row.blocks,
    provider: row.provider,
    clientId: row.clientId,
    createdAt: row.createdAt,
  };
}

export function getConversation(ctx: Ctx, id: string): ConversationRow | undefined {
  return ctx.db.select().from(C).where(eq(C.id, id)).get();
}

/** 按时间顺序；同一毫秒的按插入顺序 */
export function listMessages(ctx: Ctx, conversationId: string): MessageRow[] {
  return ctx.db.select().from(M).where(eq(M.conversationId, conversationId)).orderBy(asc(M.createdAt), sql`rowid`).all();
}

export function conversationView(ctx: Ctx, id: string): ChatConversation {
  return toConversation(getConversation(ctx, id)!, machineNames(ctx.db));
}

function touchConversation(ctx: Ctx, id: string) {
  ctx.db.update(C).set({ updatedAt: nowIso(ctx) }).where(eq(C.id, id)).run();
}

function saveBlocks(ctx: Ctx, messageId: string, blocks: ChatBlock[]) {
  ctx.db.update(M).set({ blocks, updatedAt: nowIso(ctx) }).where(eq(M.id, messageId)).run();
}

// ---------- 同一对话同时只跑一轮 ----------

const busy = new Set<string>();
export const isBusy = (conversationId: string) => busy.has(conversationId);
/** 占住对话；已被占用返回 false */
export function claim(conversationId: string): boolean {
  if (busy.has(conversationId)) return false;
  busy.add(conversationId);
  return true;
}
export const release = (conversationId: string) => busy.delete(conversationId);

// ---------- 对话 ----------

/** 新建对话，标题取第一条消息前 30 字 */
export function createConversation(ctx: Ctx, machineId: string, firstMessage: string): ConversationRow {
  const ts = nowIso(ctx);
  const title = Array.from(firstMessage.replace(/\s+/g, " ").trim()).slice(0, 30).join("") || "对话";
  const row: ConversationRow = { id: crypto.randomUUID(), title, status: "active", noteId: null, machineId, createdAt: ts, updatedAt: ts };
  ctx.db.insert(C).values(row).run();
  return row;
}

export function insertUserMessage(ctx: Ctx, conversationId: string, text: string, clientId: string | null): MessageRow {
  const ts = nowIso(ctx);
  const row: MessageRow = {
    id: crypto.randomUUID(),
    conversationId,
    role: "user",
    blocks: [{ type: "text", text }],
    provider: null,
    clientId,
    createdAt: ts,
    updatedAt: ts,
  };
  ctx.db.insert(M).values(row).run();
  // 发新消息就重新激活已结束的对话
  ctx.db.update(C).set({ status: "active", updatedAt: ts }).where(eq(C.id, conversationId)).run();
  return row;
}

/**
 * 用户没确认就发了新消息：之前等确认的调用算拒绝；进程中断留下的 running 算出错。
 * 保证喂给模型的历史里每个工具调用都有结果。
 */
export function settleDangling(ctx: Ctx, conversationId: string): Array<{ messageId: string; call: ToolCallBlock }> {
  const settled: Array<{ messageId: string; call: ToolCallBlock }> = [];
  for (const m of listMessages(ctx, conversationId)) {
    if (m.role !== "assistant") continue;
    let changed = false;
    const blocks = m.blocks.map((b): ChatBlock => {
      if (b.type !== "tool_call" || (b.status !== "awaiting_confirm" && b.status !== "running")) return b;
      changed = true;
      const call: ToolCallBlock =
        b.status === "awaiting_confirm"
          ? { ...b, status: "rejected", output: "用户没有确认就发了新消息，未执行" }
          : { ...b, status: "error", output: "执行中断，结果未知" };
      settled.push({ messageId: m.id, call });
      return call;
    });
    if (changed) saveBlocks(ctx, m.id, blocks);
  }
  return settled;
}

/** 等确认的调用 id */
export const awaitingIds = (blocks: ChatBlock[]) =>
  blocks.flatMap((b) => (b.type === "tool_call" && b.status === "awaiting_confirm" ? [b.id] : []));

function historyOf(rows: MessageRow[]): LlmMessage[] {
  return rows.flatMap((r): LlmMessage[] =>
    r.role === "user"
      ? [{ role: "user", content: r.blocks.flatMap((b) => (b.type === "text" ? [{ type: "text" as const, text: b.text }] : [])) }]
      : blocksToMessages(r.blocks),
  );
}

// ---------- prompt 和工具 ----------

export async function buildChatSystem(ctx: Ctx, bridge: AgentBridge, requester: string): Promise<string> {
  const header = `# 运行环境
你是用户的人生 agent，这次运行在服务器上（服务器端 agent），用户通过手机或网页（${requester}）和你对话。
今天是 ${todayOf(ctx)}（${ctx.config.timeZone}）。
- 你没有本机文件。refs 指向的文件在用户的电脑上，你读不到原文，只能依据摘要，不要编造文件内容。
- 可用工具：life_sys 的工具（目标、记录、决策、笔记、profile/principles）和知识库工具 kb_*（vault 的服务器克隆）。
- 结构性改动（新建或修改目标、改权重或状态、改 profile/principles）会在界面上弹出确认卡片，用户点同意才执行；被拒绝就照用户的意思调整，不要换个工具绕过去。
- 你写的知识库页面会自动带上 by: server-agent、reviewed: false。
- 用户在手机上看，回复要短：先给结论，必要时再分点，不写长篇。
- 下面的总览和知识库索引是对话开始时的快照，最新数据以工具查询为准。`;
  let overview: string;
  try {
    const r = await bridge.call("get_overview", {});
    overview = r.isError ? `（get_overview 出错：${r.text}）` : r.text;
  } catch (err) {
    overview = `（get_overview 出错：${err instanceof Error ? err.message : String(err)}）`;
  }
  const index = await wikiIndex(ctx);
  return [
    header,
    `# 规则（vault/AGENTS.md）\n\n${await vaultRules(ctx)}`,
    `# 当前总览（get_overview）\n\n${overview}`,
    `# 知识库索引（wiki/index.md）\n\n${index ?? (ctx.kb ? "（还没有 wiki/index.md）" : "（服务器没有配置知识库，kb 工具不可用）")}`,
  ].join("\n\n");
}

export function chatToolSet(ctx: Ctx, bridge: AgentBridge, title: string): ToolSet {
  const local = ctx.kb
    ? [
        ...kbReadTools(ctx.kb),
        ...kbWriteTools(ctx.kb, async (desc, fn) => {
          const path = desc.slice(desc.indexOf(" ") + 1);
          const r = await ctx.kb!.transaction(`chat | ${title}: ${path}`, fn);
          return r.commit ? `已写入并提交 ${r.commit.slice(0, 8)}：${r.touched.join("、")}` : "没有改动（内容相同）";
        }),
      ]
    : [];
  return makeToolSet(local, { defs: bridge.tools(), call: (n, i) => bridge.call(n, i) });
}

// ---------- 一轮 ----------

export interface RoundInput {
  conversation: ConversationRow;
  /** 请求方机器名（写进 prompt） */
  requester: string;
  /** 确认后继续：已有的 assistant 消息和用户的决定 */
  resume?: { messageId: string; decisions: Array<{ callId: string; approve: boolean }> };
}

/**
 * 跑一轮。事件经 emit 推出（不等待写出，客户端断开也会跑完并落库）。
 * 正常结束返回；模型或网络出错时先保存已有的块、发 assistant_end，再抛出。调用方负责发 done / error。
 */
export async function runChatRound(ctx: Ctx, input: RoundInput, emit: Emit): Promise<void> {
  const provider = chatProvider(ctx);
  if (!provider) throw new Error("服务器没有配置模型");
  const conv = input.conversation;
  const bridge = await getBridge(ctx);
  const tools = chatToolSet(ctx, bridge, conv.title);
  const rows = listMessages(ctx, conv.id);

  let msg: MessageRow;
  if (input.resume) {
    const found = rows.find((r) => r.id === input.resume!.messageId);
    if (!found) throw new Error("消息不存在");
    msg = found;
  } else {
    const ts = nowIso(ctx);
    msg = { id: crypto.randomUUID(), conversationId: conv.id, role: "assistant", blocks: [], provider: provider.name, clientId: null, createdAt: ts, updatedAt: ts };
    ctx.db.insert(M).values(msg).run();
  }
  const blocks: ChatBlock[] = structuredClone(msg.blocks);
  // 本轮 assistant 消息之前的都是历史（新建的还没在 rows 里）
  const at = rows.findIndex((r) => r.id === msg.id);
  const history = historyOf(at === -1 ? rows : rows.slice(0, at));
  const persist = () => saveBlocks(ctx, msg.id, blocks);
  const view = (): ChatMessage => toChatMessage({ ...msg, blocks: structuredClone(blocks) });
  const hooks = {
    onText: (text: string) => emit({ type: "text_delta", messageId: msg.id, text }),
    onToolCall: (call: ToolCallBlock) => emit({ type: "tool_call", messageId: msg.id, call: { ...call } }),
    onToolUpdate: (call: ToolCallBlock) => emit({ type: "tool_update", messageId: msg.id, call: { ...call } }),
    onCheckpoint: persist,
  };

  emit({ type: "assistant_start", messageId: msg.id });
  try {
    if (input.resume) {
      for (const d of input.resume.decisions) {
        const b = blocks.find((x): x is ToolCallBlock => x.type === "tool_call" && x.id === d.callId);
        if (!b || b.status !== "awaiting_confirm") continue;
        if (d.approve) {
          await executeCall(tools, b, hooks);
        } else {
          b.status = "rejected";
          b.output = "用户拒绝";
          hooks.onToolUpdate(b);
        }
        persist();
      }
    }
    // 还有没决定的调用就继续等
    const pending = awaitingIds(blocks);
    if (!pending.length) {
      const system = await buildChatSystem(ctx, bridge, input.requester);
      await runAgentLoop({ llm: ctx.llm, provider, system, history, blocks, tools, needsConfirm, hooks });
    }
  } catch (err) {
    for (const b of blocks) {
      if (b.type === "tool_call" && b.status === "running") {
        b.status = "error";
        b.output = "执行中断";
      }
    }
    persist();
    touchConversation(ctx, conv.id);
    emit({ type: "assistant_end", message: view() });
    throw err;
  }
  persist();
  touchConversation(ctx, conv.id);
  emit({ type: "assistant_end", message: view() });
  const waiting = awaitingIds(blocks);
  if (waiting.length) emit({ type: "awaiting_confirm", messageId: msg.id, callIds: waiting });
}

// ---------- 结束对话：总结成 agent 笔记 ----------

const summaryOutput = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().min(1),
  goalIds: z.array(z.string()).optional(),
});

const SUMMARY_SYSTEM = `你把用户和服务器端人生 agent 的一次手机对话整理成一条 agent 笔记，让电脑上的 agent 下次能接上。
- summary 用 Markdown，写要点、结论、做了哪些改动（记录、目标、决策、知识库页面）、还没办完的事。简洁。
- 日记、情绪、心事属于敏感内容，不要写进笔记，除非对话里用户明确要求记下来。
- goalIds 只填对话里明确涉及的目标 id。
只输出一个 JSON 对象：{"title": "...", "summary": "...", "goalIds": ["..."]}`;

function transcript(rows: MessageRow[]): string {
  const lines: string[] = [];
  for (const r of rows) {
    for (const b of r.blocks) {
      if (b.type === "text") lines.push(`${r.role === "user" ? "用户" : "agent"}：${b.text}`);
      else lines.push(`（agent 调用 ${b.name} ${JSON.stringify(b.input).slice(0, 300)} → ${b.status}${b.output ? `：${b.output.slice(0, 200)}` : ""}）`);
    }
  }
  const s = lines.join("\n");
  return s.length > 40_000 ? `……（前面省略）\n${s.slice(-40_000)}` : s;
}

/**
 * 结束对话：用消化模型总结，经 server-agent 身份写 agent 笔记，状态改 ended。
 * 已结束的直接返回。模型出错时抛出，对话保持 active（下次清扫再试）。
 */
export async function endConversation(ctx: Ctx, conversationId: string): Promise<ChatConversation> {
  const conv = getConversation(ctx, conversationId);
  if (!conv) throw new Error("对话不存在");
  if (conv.status === "ended") return conversationView(ctx, conv.id);
  const rows = listMessages(ctx, conv.id);
  let noteId: string | null = null;
  if (rows.some((r) => r.role === "assistant" && r.blocks.length)) {
    const provider = digestProvider(ctx);
    if (!provider) throw new Error("服务器没有配置模型");
    const bridge = await getBridge(ctx);
    const out = await completeJson(
      ctx.llm,
      provider,
      { system: SUMMARY_SYSTEM, user: `对话标题：${conv.title}\n\n${transcript(rows)}` },
      summaryOutput,
    );
    const goalIds = new Set(ctx.db.select({ id: schema.goals.id }).from(schema.goals).all().map((g) => g.id));
    const note = await bridge.api.post<{ id: string }>("/api/notes", {
      title: out.title,
      summary: out.summary,
      goalIds: (out.goalIds ?? []).filter((id) => goalIds.has(id)),
      clientId: `chat:${conv.id}:${rows.length}`,
    });
    noteId = note.id;
  }
  ctx.db.update(C).set({ status: "ended", noteId: noteId ?? conv.noteId, updatedAt: nowIso(ctx) }).where(eq(C.id, conv.id)).run();
  return conversationView(ctx, conv.id);
}

/** 结束 30 分钟没有新消息的对话。返回结束了几个；集成时定时调用 */
export async function sweepIdleConversations(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - IDLE_MS).toISOString();
  const idle = ctx.db.select().from(C).where(and(eq(C.status, "active"), lt(C.updatedAt, cutoff))).orderBy(desc(C.updatedAt)).all();
  let ended = 0;
  for (const c of idle) {
    if (!claim(c.id)) continue;
    try {
      await endConversation(ctx, c.id);
      ended++;
    } catch (err) {
      console.error(`[chat] 结束对话 ${c.id} 失败`, err);
    } finally {
      release(c.id);
    }
  }
  return ended;
}
