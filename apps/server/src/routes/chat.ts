// 服务器端 agent 对话路由（/api/chat*）。契约见 packages/shared/src/api.ts 和 chat.ts。
// 一轮在后台跑完并落库，SSE 只是把事件转给客户端：客户端断开不影响这一轮。
import { and, desc, eq } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import {
  chatConfirmInput,
  chatSendInput,
  listConversationsQuery,
  type ChatConversationDetail,
  type ChatStreamEvent,
} from "@life/shared";
import type { AppEnv, AuthInfo, Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { HttpError, notFound, parseInput, queryObject, readJson } from "../http.ts";
import { AGENT_MACHINE } from "../services/agent-bridge.ts";
import {
  claim,
  conversationView,
  createConversation,
  endConversation,
  getConversation,
  insertUserMessage,
  listMessages,
  release,
  runChatRound,
  settleDangling,
  toChatMessage,
  toConversation,
  type Emit,
} from "../services/agent-chat.ts";
import { chatProvider, digestProvider } from "../services/agent-prompt.ts";
import { machineNames } from "../services/mappers.ts";

const C = schema.chatConversations;
const M = schema.chatMessages;

const NO_MODEL = { error: "服务器没有配置模型，不能使用对话" };
const BUSY = "这个对话正在回复中，请稍后再试";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 网页（cookie）和手机（bearer）都能用；server-agent 自己不能再开对话，免得套娃 */
function requester(c: Context<AppEnv>): AuthInfo {
  const auth = c.get("auth");
  if (auth.machine.name === AGENT_MACHINE) throw new HttpError(403, "server-agent 不能调用对话接口");
  return auth;
}

/**
 * 在后台跑 run（结束时释放对话），事件排队写成 SSE：每个事件一行 `data: <JSON>`，以 done 或 error 结束。
 * 调用前必须已经 claim(conversationId)。
 */
function roundStream(c: Context<AppEnv>, ctx: Ctx, conversationId: string, run: (emit: Emit) => Promise<void>) {
  const queue: ChatStreamEvent[] = [];
  let finished = false;
  let wake: (() => void) | null = null;
  const emit: Emit = (ev) => {
    queue.push(ev);
    wake?.();
  };
  ctx.background.run(async () => {
    try {
      await run(emit);
      emit({ type: "done" });
    } catch (err) {
      console.error("[chat]", err);
      emit({ type: "error", error: errorText(err) });
    } finally {
      release(conversationId);
      finished = true;
      wake?.();
    }
  });
  return streamSSE(c, async (stream) => {
    for (;;) {
      while (queue.length) {
        if (stream.aborted) return;
        await stream.writeSSE({ data: JSON.stringify(queue.shift()) });
      }
      if (finished) return;
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
  });
}

export function chatRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();

  r.post("/chat", async (c) => {
    const auth = requester(c);
    if (!chatProvider(ctx)) return c.json(NO_MODEL, 503);
    const input = parseInput(chatSendInput, await readJson(c));

    // 同一 clientId 重发：不再跑一轮，只告诉客户端它属于哪个对话
    if (input.clientId) {
      const seen = ctx.db.select().from(M).where(eq(M.clientId, input.clientId)).get();
      if (seen) {
        const conversation = conversationView(ctx, seen.conversationId);
        return streamSSE(c, async (stream) => {
          for (const ev of [{ type: "conversation", conversation }, { type: "done" }] satisfies ChatStreamEvent[]) {
            await stream.writeSSE({ data: JSON.stringify(ev) });
          }
        });
      }
    }

    let conv = input.conversationId ? getConversation(ctx, input.conversationId) : undefined;
    if (input.conversationId && !conv) throw notFound("对话");
    if (conv) {
      if (!claim(conv.id)) throw new HttpError(409, BUSY);
    } else {
      conv = createConversation(ctx, auth.machine.id, input.message);
      claim(conv.id);
    }
    const convId = conv.id;
    let settled: ReturnType<typeof settleDangling>;
    let user: ReturnType<typeof insertUserMessage>;
    try {
      settled = settleDangling(ctx, convId);
      user = insertUserMessage(ctx, convId, input.message, input.clientId ?? null);
    } catch (err) {
      release(convId);
      throw err;
    }
    return roundStream(c, ctx, convId, async (emit) => {
      emit({ type: "conversation", conversation: conversationView(ctx, convId) });
      for (const s of settled) emit({ type: "tool_update", messageId: s.messageId, call: s.call });
      emit({ type: "user_message", message: toChatMessage(user) });
      await runChatRound(ctx, { conversation: getConversation(ctx, convId)!, requester: auth.machine.name }, emit);
    });
  });

  r.post("/chat/confirm", async (c) => {
    const auth = requester(c);
    if (!chatProvider(ctx)) return c.json(NO_MODEL, 503);
    const input = parseInput(chatConfirmInput, await readJson(c));
    const conv = getConversation(ctx, input.conversationId);
    if (!conv) throw notFound("对话");
    const msg = ctx.db
      .select()
      .from(M)
      .where(and(eq(M.id, input.messageId), eq(M.conversationId, conv.id)))
      .get();
    if (!msg || msg.role !== "assistant") throw notFound("消息");
    for (const d of input.decisions) {
      const b = msg.blocks.find((x) => x.type === "tool_call" && x.id === d.callId);
      if (!b) throw new HttpError(400, `工具调用 ${d.callId} 不在这条消息里`);
      if (b.type === "tool_call" && b.status !== "awaiting_confirm") throw new HttpError(409, `工具调用 ${d.callId} 不在等待确认（当前 ${b.status}）`);
    }
    if (!claim(conv.id)) throw new HttpError(409, BUSY);
    return roundStream(c, ctx, conv.id, async (emit) => {
      emit({ type: "conversation", conversation: conversationView(ctx, conv.id) });
      await runChatRound(
        ctx,
        { conversation: conv, requester: auth.machine.name, resume: { messageId: msg.id, decisions: input.decisions } },
        emit,
      );
    });
  });

  r.get("/chat/conversations", (c) => {
    const q = parseInput(listConversationsQuery, queryObject(c));
    const names = machineNames(ctx.db);
    const rows = ctx.db.select().from(C).orderBy(desc(C.updatedAt)).limit(q.limit ?? 50).all();
    return c.json(rows.map((row) => toConversation(row, names)));
  });

  r.get("/chat/conversations/:id", (c) => {
    const row = getConversation(ctx, c.req.param("id"));
    if (!row) throw notFound("对话");
    const detail: ChatConversationDetail = {
      ...toConversation(row, machineNames(ctx.db)),
      messages: listMessages(ctx, row.id).map(toChatMessage),
    };
    return c.json(detail);
  });

  r.post("/chat/conversations/:id/end", async (c) => {
    requester(c);
    const row = getConversation(ctx, c.req.param("id"));
    if (!row) throw notFound("对话");
    if (row.status === "ended") return c.json(conversationView(ctx, row.id));
    if (!digestProvider(ctx)) return c.json(NO_MODEL, 503);
    if (!claim(row.id)) throw new HttpError(409, BUSY);
    try {
      return c.json(await endConversation(ctx, row.id));
    } catch (err) {
      throw new HttpError(502, `总结对话失败：${errorText(err)}`);
    } finally {
      release(row.id);
    }
  });

  return r;
}
