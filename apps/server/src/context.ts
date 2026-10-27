// 路由共用的依赖和 Hono 环境类型。
import { dayOf, type EntrySource, type EventSource } from "@life/shared";
import type { AppConfig } from "./config.ts";
import type { Db, schema } from "./db/index.ts";
import type { DigestRunner, KbService } from "./services/kb-types.ts";
import type { LlmClient } from "./services/llm.ts";

export type MachineRow = typeof schema.machines.$inferSelect;

export interface AuthInfo {
  machine: MachineRow;
  /** cookie = 网页（用户本人），bearer = 电脑端 agent */
  via: "cookie" | "bearer";
}

export type AppEnv = { Variables: { auth: AuthInfo } };

/** 后台任务（粗分析）的登记处，测试里可以等它跑完 */
export class Background {
  private tasks = new Set<Promise<unknown>>();
  run(fn: () => Promise<unknown>) {
    const p: Promise<unknown> = fn()
      .catch((err) => console.error("[background]", err))
      .finally(() => this.tasks.delete(p));
    this.tasks.add(p);
  }
  async idle() {
    while (this.tasks.size > 0) await Promise.all([...this.tasks]);
  }
}

export interface Ctx {
  db: Db;
  config: AppConfig;
  llm: LlmClient;
  now: () => Date;
  background: Background;
  /** 知识库；config.vault.dir 为 null 时没有 */
  kb: KbService | null;
  /** 消化原稿；没配置模型时没有，投喂只存原稿 */
  digest: DigestRunner | null;
  /** 进程内调用本服务的 API（服务器端 agent 复用 MCP 工具时用），不走网络 */
  selfFetch: (req: Request) => Promise<Response>;
}

export const nowIso = (ctx: Ctx) => ctx.now().toISOString();
export const todayOf = (ctx: Ctx) =>
  dayOf(ctx.now(), { timeZone: ctx.config.timeZone, dayStartHour: ctx.config.dayStartHour });

export const entrySourceOf = (a: AuthInfo): EntrySource => (a.via === "cookie" ? "user" : "agent");
export const eventSourceOf = (a: AuthInfo): EventSource => (a.via === "cookie" ? "user" : "agent");
