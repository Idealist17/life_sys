// 知识库路由（/api/kb/*）。契约见 packages/shared/src/api.ts 和 kb.ts。
// 占位：kb-server 实现。
import { Hono } from "hono";
import type { AppEnv, Ctx } from "../context.ts";

export function kbRoutes(_ctx: Ctx) {
  const r = new Hono<AppEnv>();
  r.all("/kb/*", (c) => c.json({ error: "知识库尚未实现" }, 501));
  return r;
}
