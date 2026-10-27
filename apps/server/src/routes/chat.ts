// 服务器端 agent 对话路由（/api/chat*）。契约见 packages/shared/src/api.ts 和 chat.ts。
// 占位：agent-runtime 实现。
import { Hono } from "hono";
import type { AppEnv, Ctx } from "../context.ts";

export function chatRoutes(_ctx: Ctx) {
  const r = new Hono<AppEnv>();
  r.all("/chat", (c) => c.json({ error: "对话尚未实现" }, 501));
  r.all("/chat/*", (c) => c.json({ error: "对话尚未实现" }, 501));
  return r;
}
