// 鉴权：网页密码登录 + cookie 会话；电脑端 Bearer token。
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lt } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Ctx } from "./context.ts";
import { schema, WEB_MACHINE } from "./db/index.ts";
import { sha256 } from "./hash.ts";
import { HttpError } from "./http.ts";
import { findByToken } from "./services/machines.ts";

export const SESSION_COOKIE = "life_session";
export const SESSION_DAYS = 30;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 10 * 60_000;

/** 先各自哈希成定长再比较，长度不同也不泄露时间差 */
export function passwordMatches(input: string, expected: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** 按 IP 计失败次数的内存限速 */
export class LoginLimiter {
  private failures = new Map<string, number[]>();
  constructor(private now: () => number = Date.now) {}
  private recent(ip: string): number[] {
    const cutoff = this.now() - LOGIN_WINDOW_MS;
    const list = (this.failures.get(ip) ?? []).filter((t) => t > cutoff);
    if (list.length) this.failures.set(ip, list);
    else this.failures.delete(ip);
    return list;
  }
  blocked(ip: string): boolean {
    return this.recent(ip).length >= LOGIN_MAX_FAILURES;
  }
  fail(ip: string) {
    this.failures.set(ip, [...this.recent(ip), this.now()]);
  }
  reset(ip: string) {
    this.failures.delete(ip);
  }
}

/** 本机回环或内网地址：视为反向代理（Docker 里 nginx 的请求来自网桥地址，如 172.17.0.1） */
export function isProxyAddress(ip: string) {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (v4 === "::1") return true;
  const m = v4.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return /^f[cd]/i.test(v4); // IPv6 ULA
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 客户端 IP。直连时用 socket 地址；socket 是本机或内网（反向代理）时信任 X-Forwarded-For 的最后一项
 * （代理追加的那一项），这样客户端自己伪造的前几项不起作用。
 * 前提是服务端口只对代理开放（docker-compose 里绑定 127.0.0.1）。
 */
export function clientIp(c: Context): string {
  const server = c.env as { requestIP?: (r: Request) => { address: string } | null } | undefined;
  const peer = server?.requestIP?.(c.req.raw)?.address ?? null;
  const xff = c.req.header("x-forwarded-for");
  if ((peer === null || isProxyAddress(peer)) && xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  return peer ?? "unknown";
}

export function createSession(ctx: Ctx, c: Context) {
  const sid = randomBytes(32).toString("base64url");
  const now = ctx.now();
  const ts = now.toISOString();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  ctx.db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, ts)).run();
  ctx.db.insert(schema.sessions).values({ id: sha256(sid), expiresAt: expires.toISOString(), createdAt: ts, updatedAt: ts }).run();
  setCookie(c, SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "Lax",
    secure: ctx.config.cookieSecure,
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function destroySession(ctx: Ctx, c: Context) {
  const sid = getCookie(c, SESSION_COOKIE);
  if (sid) ctx.db.delete(schema.sessions).where(eq(schema.sessions.id, sha256(sid))).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: ctx.config.cookieSecure });
}

const PUBLIC_PATHS = new Set(["/api/health", "/api/auth/login"]);

/** /api/* 的鉴权中间件。机器身份只来自 token / cookie，不看客户端自报字段 */
export function requireAuth(ctx: Ctx): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (PUBLIC_PATHS.has(c.req.path)) return next();
    const ts = ctx.now().toISOString();
    const header = c.req.header("authorization");
    if (header !== undefined) {
      const m = header.match(/^Bearer\s+(\S+)$/i);
      const machine = m ? findByToken(ctx.db, m[1]!) : undefined;
      if (!machine) throw new HttpError(401, "token 无效或已吊销");
      ctx.db.update(schema.machines).set({ lastSeenAt: ts }).where(eq(schema.machines.id, machine.id)).run();
      c.set("auth", { machine: { ...machine, lastSeenAt: ts }, via: "bearer" });
      return next();
    }
    const sid = getCookie(c, SESSION_COOKIE);
    const session = sid
      ? ctx.db
          .select()
          .from(schema.sessions)
          .where(and(eq(schema.sessions.id, sha256(sid)), gt(schema.sessions.expiresAt, ts)))
          .get()
      : undefined;
    if (!session) throw new HttpError(401, "未登录");
    const web = ctx.db.select().from(schema.machines).where(eq(schema.machines.name, WEB_MACHINE)).get();
    if (!web) throw new HttpError(500, "web 机器记录缺失");
    ctx.db.update(schema.machines).set({ lastSeenAt: ts }).where(eq(schema.machines.id, web.id)).run();
    c.set("auth", { machine: { ...web, lastSeenAt: ts }, via: "cookie" });
    return next();
  };
}

/** 只允许网页会话（机器管理、隐私设置这类操作不让 agent token 做） */
export function requireWeb(c: Context<AppEnv>) {
  if (c.get("auth").via !== "cookie") throw new HttpError(403, "该操作只能在网页上进行");
}
