// 对话页的流式状态归并：把 ChatStreamEvent 合并进消息列表。纯函数，方便单测。
import type { ChatBlock, ChatMessage, ChatStreamEvent } from "@life/shared";

export type ToolCallBlock = Extract<ChatBlock, { type: "tool_call" }>;

function updateMessage(msgs: ChatMessage[], id: string, fn: (m: ChatMessage) => ChatMessage): ChatMessage[] {
  const i = msgs.findIndex((m) => m.id === id);
  if (i === -1) return msgs;
  const next = msgs.slice();
  next[i] = fn(msgs[i]!);
  return next;
}

function upsertCall(m: ChatMessage, call: ToolCallBlock): ChatMessage {
  const i = m.blocks.findIndex((b) => b.type === "tool_call" && b.id === call.id);
  const blocks = m.blocks.slice();
  if (i === -1) blocks.push(call);
  else blocks[i] = call;
  return { ...m, blocks };
}

/** 收到的事件合并进消息列表；和消息无关的事件（conversation、done、error…）原样返回 */
export function applyChatEvent(msgs: ChatMessage[], e: ChatStreamEvent, conversationId: string): ChatMessage[] {
  switch (e.type) {
    case "user_message": {
      // 替换掉本地先显示的那条（按 clientId 对上），否则追加
      const i = msgs.findIndex(
        (m) => m.id === e.message.id || (m.role === "user" && !!m.clientId && m.clientId === e.message.clientId),
      );
      if (i === -1) return [...msgs, e.message];
      const next = msgs.slice();
      next[i] = e.message;
      return next;
    }
    case "assistant_start":
      if (msgs.some((m) => m.id === e.messageId)) return msgs;
      return [
        ...msgs,
        {
          id: e.messageId,
          conversationId,
          role: "assistant",
          blocks: [],
          provider: null,
          clientId: null,
          createdAt: new Date().toISOString(),
        },
      ];
    case "text_delta":
      return updateMessage(msgs, e.messageId, (m) => {
        const last = m.blocks[m.blocks.length - 1];
        const blocks = m.blocks.slice();
        if (last?.type === "text") blocks[blocks.length - 1] = { type: "text", text: last.text + e.text };
        else blocks.push({ type: "text", text: e.text });
        return { ...m, blocks };
      });
    case "tool_call":
    case "tool_update":
      return updateMessage(msgs, e.messageId, (m) => upsertCall(m, e.call));
    case "assistant_end": {
      const i = msgs.findIndex((m) => m.id === e.message.id);
      if (i === -1) return [...msgs, e.message];
      const next = msgs.slice();
      next[i] = e.message;
      return next;
    }
    case "awaiting_confirm": {
      // 正常情况下 tool_call / tool_update 已经带了 awaiting_confirm；这里兜底，保证按钮会出现
      const ids = new Set(e.callIds);
      return updateMessage(msgs, e.messageId, (m) => ({
        ...m,
        blocks: m.blocks.map((b) =>
          b.type === "tool_call" && ids.has(b.id) && b.status !== "awaiting_confirm" ? { ...b, status: "awaiting_confirm" } : b,
        ),
      }));
    }
    default:
      return msgs;
  }
}

/** 最后一条 assistant 消息里等确认的工具调用（刷新页面后也能从历史里恢复） */
export function pendingConfirm(msgs: readonly ChatMessage[]): { messageId: string; calls: ToolCallBlock[] } | null {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!;
    if (m.role !== "assistant") continue;
    const calls = m.blocks.filter((b): b is ToolCallBlock => b.type === "tool_call" && b.status === "awaiting_confirm");
    return calls.length ? { messageId: m.id, calls } : null;
  }
  return null;
}
