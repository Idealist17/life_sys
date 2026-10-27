// 组装 Hono 应用。index.ts 负责读配置、开库、监听端口；测试直接用 createApp。
import { existsSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { Hono } from "hono";
import { requireAuth } from "./auth.ts";
import type { AppConfig } from "./config.ts";
import { type AppEnv, Background, type Ctx } from "./context.ts";
import type { Db } from "./db/index.ts";
import { HttpError } from "./http.ts";
import { decisionRoutes } from "./routes/decisions.ts";
import { goalRoutes } from "./routes/goals.ts";
import { journalRoutes } from "./routes/journal.ts";
import { logRoutes } from "./routes/logs.ts";
import { noteRoutes } from "./routes/notes.ts";
import { systemRoutes } from "./routes/system.ts";
import { chatRoutes } from "./routes/chat.ts";
import { kbRoutes } from "./routes/kb.ts";
import type { DigestRunner, KbService } from "./services/kb-types.ts";
import { fetchLlm, type LlmClient } from "./services/llm.ts";

export interface CreateAppOptions {
  db: Db;
  config: AppConfig;
  llm?: LlmClient;
  /** 测试用：固定"现在" */
  now?: () => Date;
  kb?: KbService | null;
  /** 消化原稿的实现需要 ctx（模型、自调用），所以传工厂 */
  makeDigest?: (ctx: Ctx) => DigestRunner | null;
}

export function createApp(opts: CreateAppOptions) {
  const background = new Background();
  const ctx: Ctx = {
    db: opts.db,
    config: opts.config,
    llm: opts.llm ?? fetchLlm,
    now: opts.now ?? (() => new Date()),
    background,
    kb: opts.kb ?? null,
    digest: null,
    selfFetch: async (req) => app.fetch(req),
  };
  ctx.digest = opts.makeDigest?.(ctx) ?? null;

  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(err.details === undefined ? { error: err.message } : { error: err.message, details: err.details }, err.status);
    }
    console.error("[error]", err);
    return c.json({ error: "服务器内部错误" }, 500);
  });

  app.use("/api/*", requireAuth(ctx));
  for (const routes of [systemRoutes, goalRoutes, logRoutes, journalRoutes, decisionRoutes, noteRoutes, kbRoutes, chatRoutes]) {
    app.route("/api", routes(ctx));
  }
  app.all("/api/*", (c) => c.json({ error: "接口不存在" }, 404));

  const dist = opts.config.webDist;
  if (dist && existsSync(join(dist, "index.html"))) mountStatic(app, dist);

  return { app, ctx, idle: () => background.idle() };
}

/** 托管前端构建产物；找不到文件时回落到 index.html（SPA 路由） */
function mountStatic(app: Hono<AppEnv>, dist: string) {
  const root = normalize(dist + sep);
  const fileAt = (urlPath: string): string | null => {
    let rel: string;
    try {
      rel = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    const p = normalize(join(root, rel));
    if (!p.startsWith(root)) return null;
    try {
      return statSync(p).isFile() ? p : null;
    } catch {
      return null;
    }
  };
  app.get("*", (c) => {
    const p = fileAt(c.req.path);
    if (p) {
      const immutable = c.req.path.startsWith("/assets/");
      return new Response(Bun.file(p), {
        headers: { "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache" },
      });
    }
    return new Response(Bun.file(join(root, "index.html")), { headers: { "cache-control": "no-cache" } });
  });
}
