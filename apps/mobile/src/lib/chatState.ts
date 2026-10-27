// 对话界面状态：把 ChatStreamEvent 依次应用到消息列表上。纯函数，便于测试。
import type { ChatBlock, ChatConversation, ChatMessage, ChatStreamEvent } from "@life/shared";

export type ToolCall = Extract<ChatBlock, { type: "tool_call" }>;

export interface ChatViewState {
  conversation: ChatConversation | null;
  messages: ChatMessage[];
  /** 正在接收流 */
  streaming: boolean;
  /** 等用户确认的工具调用：assistant 消息 id + 调用 id */
  pending: { messageId: string; callIds: string[] } | null;
  error: string | null;
}

export const initialChatState: ChatViewState = {
  conversation: null,
  messages: [],
  streaming: false,
  pending: null,
  error: null,
};

/** 从服务器加载的对话详情恢复状态；最后一条消息里还有 awaiting_confirm 的调用时恢复确认 */
export function stateFromDetail(conversation: ChatConversation, messages: ChatMessage[]): ChatViewState {
  const last = messages[messages.length - 1];
  const waiting =
    last?.role === "assistant"
      ? last.blocks.filter((b): b is ToolCall => b.type === "tool_call" && b.status === "awaiting_confirm")
      : [];
  return {
    conversation,
    messages,
    streaming: false,
    pending: waiting.length && last ? { messageId: last.id, callIds: waiting.map((c) => c.id) } : null,
    error: null,
  };
}

function updateMessage(s: ChatViewState, id: string, f: (m: ChatMessage) => ChatMessage): ChatViewState {
  return { ...s, messages: s.messages.map((m) => (m.id === id ? f(m) : m)) };
}

function upsertCall(m: ChatMessage, call: ToolCall): ChatMessage {
  const i = m.blocks.findIndex((b) => b.type === "tool_call" && b.id === call.id);
  if (i === -1) return { ...m, blocks: [...m.blocks, call] };
  const blocks = m.blocks.slice();
  blocks[i] = call;
  return { ...m, blocks };
}

function emptyAssistant(s: ChatViewState, id: string): ChatMessage {
  return {
    id,
    conversationId: s.conversation?.id ?? "",
    role: "assistant",
    blocks: [],
    provider: null,
    clientId: null,
    createdAt: new Date().toISOString(),
  };
}

export type ChatAction =
  | { type: "event"; event: ChatStreamEvent }
  /** 发出消息时先显示一条本地消息，服务器的 user_message 按 clientId 替换它 */
  | { type: "send"; text: string; clientId: string }
  /** 发出确认后：本地先把被拒的标成 rejected，开始接流 */
  | { type: "confirm"; decisions: { callId: string; approve: boolean }[] }
  | { type: "stream_failed"; error: string }
  | { type: "reset"; state: ChatViewState };

export function chatReducer(s: ChatViewState, a: ChatAction): ChatViewState {
  switch (a.type) {
    case "reset":
      return a.state;
    case "send":
      return {
        ...s,
        streaming: true,
        error: null,
        pending: null,
        messages: [
          ...s.messages,
          {
            id: `local-${a.clientId}`,
            conversationId: s.conversation?.id ?? "",
            role: "user",
            blocks: [{ type: "text", text: a.text }],
            provider: null,
            clientId: a.clientId,
            createdAt: new Date().toISOString(),
          },
        ],
      };
    case "confirm": {
      const p = s.pending;
      if (!p) return s;
      const rejected = new Set(a.decisions.filter((d) => !d.approve).map((d) => d.callId));
      const next = updateMessage(s, p.messageId, (m) => ({
        ...m,
        blocks: m.blocks.map((b) =>
          b.type === "tool_call" && rejected.has(b.id) ? { ...b, status: "rejected" as const } : b,
        ),
      }));
      return { ...next, pending: null, streaming: true, error: null };
    }
    case "stream_failed":
      return { ...s, streaming: false, error: a.error };
    case "event":
      return applyEvent(s, a.event);
  }
}

export function applyEvent(s: ChatViewState, e: ChatStreamEvent): ChatViewState {
  switch (e.type) {
    case "conversation":
      return { ...s, conversation: e.conversation };
    case "user_message": {
      const i = s.messages.findIndex(
        (m) => m.id === e.message.id || (e.message.clientId && m.clientId === e.message.clientId),
      );
      if (i === -1) return { ...s, messages: [...s.messages, e.message] };
      const messages = s.messages.slice();
      messages[i] = e.message;
      return { ...s, messages };
    }
    case "assistant_start":
      if (s.messages.some((m) => m.id === e.messageId)) return s;
      return { ...s, messages: [...s.messages, emptyAssistant(s, e.messageId)] };
    case "text_delta": {
      const base = s.messages.some((m) => m.id === e.messageId)
        ? s
        : { ...s, messages: [...s.messages, emptyAssistant(s, e.messageId)] };
      return updateMessage(base, e.messageId, (m) => {
        const last = m.blocks[m.blocks.length - 1];
        if (last?.type === "text") {
          return { ...m, blocks: [...m.blocks.slice(0, -1), { type: "text", text: last.text + e.text }] };
        }
        return { ...m, blocks: [...m.blocks, { type: "text", text: e.text }] };
      });
    }
    case "tool_call":
    case "tool_update": {
      const base = s.messages.some((m) => m.id === e.messageId)
        ? s
        : { ...s, messages: [...s.messages, emptyAssistant(s, e.messageId)] };
      return updateMessage(base, e.messageId, (m) => upsertCall(m, e.call));
    }
    case "assistant_end": {
      const exists = s.messages.some((m) => m.id === e.message.id);
      return exists
        ? updateMessage(s, e.message.id, () => e.message)
        : { ...s, messages: [...s.messages, e.message] };
    }
    case "awaiting_confirm":
      return { ...s, pending: { messageId: e.messageId, callIds: e.callIds } };
    case "done":
      return { ...s, streaming: false };
    case "error":
      return { ...s, streaming: false, error: e.error };
  }
}

/** 等确认的调用对象（从消息里找） */
export function pendingCalls(s: ChatViewState): ToolCall[] {
  const p = s.pending;
  if (!p) return [];
  const m = s.messages.find((x) => x.id === p.messageId);
  if (!m) return [];
  return m.blocks.filter((b): b is ToolCall => b.type === "tool_call" && p.callIds.includes(b.id));
}
