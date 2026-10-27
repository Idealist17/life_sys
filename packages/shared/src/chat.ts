// 服务器端 agent 对话的 API 契约。网页、手机共用。
import { z } from "zod";
import { clientId, id } from "./schemas.ts";

// ---------- 实体 ----------

export const toolCallStatus = z.enum([
  /** 等用户在界面上确认（结构性改动） */
  "awaiting_confirm",
  "running",
  "done",
  "error",
  /** 用户拒绝了 */
  "rejected",
]);
export type ToolCallStatus = z.infer<typeof toolCallStatus>;

/**
 * reasoning：产出这一块的那次模型调用的推理内容（只记在那次调用的第一块上）。
 * 服务器内部用（DeepSeek 思考模式带工具时必须传回），客户端不显示。
 */
export type ChatBlock =
  | { type: "text"; text: string; reasoning?: string }
  | {
      type: "tool_call";
      reasoning?: string;
      /** 模型给的调用 id */
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: ToolCallStatus;
      /** 工具返回的文本（MCP 工具本身就返回中文文本） */
      output: string | null;
    };

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  blocks: ChatBlock[];
  /** assistant 消息用的 provider 名，user 为 null */
  provider: string | null;
  clientId: string | null;
  createdAt: string;
}

export interface ChatConversation {
  id: string;
  /** 第一条消息的前 30 字，或模型起的标题 */
  title: string;
  status: "active" | "ended";
  /** 结束时写的 agent 笔记 */
  noteId: string | null;
  machineName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatConversationDetail extends ChatConversation {
  messages: ChatMessage[];
}

/**
 * POST /api/chat 和 POST /api/chat/confirm 返回 text/event-stream。
 * 每个事件一行 `data: <JSON>`，JSON 是下面之一。流以 done 或 error 结束。
 */
export type ChatStreamEvent =
  | { type: "conversation"; conversation: ChatConversation }
  /** 用户消息已保存 */
  | { type: "user_message"; message: ChatMessage }
  | { type: "assistant_start"; messageId: string }
  | { type: "text_delta"; messageId: string; text: string }
  | { type: "tool_call"; messageId: string; call: Extract<ChatBlock, { type: "tool_call" }> }
  /** 工具调用状态变化（running → done / error，或 awaiting_confirm） */
  | { type: "tool_update"; messageId: string; call: Extract<ChatBlock, { type: "tool_call" }> }
  | { type: "assistant_end"; message: ChatMessage }
  /** 有工具在等确认，本轮暂停；用户确认后用 /api/chat/confirm 继续 */
  | { type: "awaiting_confirm"; messageId: string; callIds: string[] }
  | { type: "done" }
  | { type: "error"; error: string };

// ---------- 输入 ----------

export const chatSendInput = z.object({
  /** 不给就新建对话 */
  conversationId: id.optional(),
  message: z.string().min(1).max(20_000),
  clientId: clientId.optional(),
});
export type ChatSendInput = z.infer<typeof chatSendInput>;

export const chatConfirmInput = z.object({
  conversationId: id,
  messageId: id,
  decisions: z
    .array(z.object({ callId: z.string().min(1), approve: z.boolean() }))
    .min(1),
});
export type ChatConfirmInput = z.infer<typeof chatConfirmInput>;

export const listConversationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/**
 * 服务器端 agent 调用这个工具前是否必须等用户确认（AGENTS.md：结构性改动先问用户）。
 * 服务器强制执行，不靠模型自觉。
 */
export function needsConfirm(tool: string, input: Record<string, unknown>): boolean {
  if (tool === "create_goal" || tool === "update_goal" || tool === "update_doc") return true;
  // 改状态、改权重也是结构性改动
  if (tool === "adjust_progress") return input.field === "status" || input.field === "weight";
  return false;
}

/**
 * 增量解析 text/event-stream：把收到的文本块喂给 push，每解析出一个完整的 `data:` 事件回调一次。
 * 只处理 data 字段（多行 data 用 \n 拼接），忽略注释和其他字段。网页和手机共用。
 */
export function createSseParser(onData: (data: string) => void) {
  let buf = "";
  let data: string[] = [];
  const flushLine = (line: string) => {
    if (line === "") {
      if (data.length) onData(data.join("\n"));
      data = [];
      return;
    }
    if (line.startsWith(":")) return;
    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") data.push(value);
  };
  return {
    push(chunk: string) {
      buf += chunk;
      let nl: number;
      while ((nl = buf.search(/\r\n|\r|\n/)) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + (buf.startsWith("\r\n", nl) ? 2 : 1));
        flushLine(line);
      }
    },
    /** 流结束时调用，处理最后一个没有空行结尾的事件 */
    end() {
      if (buf) flushLine(buf);
      buf = "";
      flushLine("");
    },
  };
}

/** 解析 ChatStreamEvent，坏数据返回 null */
export function parseChatEvent(data: string): ChatStreamEvent | null {
  try {
    const v = JSON.parse(data) as ChatStreamEvent;
    return v && typeof v === "object" && typeof v.type === "string" ? v : null;
  } catch {
    return null;
  }
}
