// 知识库路由（/api/kb/*）。契约见 packages/shared/src/api.ts 和 kb.ts。
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { kbInboxInput, kbPathQuery, kbSearchQuery, listKbJobsQuery } from "@life/shared";
import { type AppEnv, type Ctx, nowIso } from "../context.ts";
import { schema } from "../db/index.ts";
import { badRequest, HttpError, notFound, parseInput, queryObject, readJson } from "../http.ts";
import { FetchBlockedError, fetchPage, type FetchedPage } from "../services/kb-fetch.ts";
import { getKbJob, listKbJobs, runKbJob, saveInbox, splitUploaded, type InboxContent } from "../services/kb-inbox.ts";
import type { KbService } from "../services/kb-types.ts";

const jobs = schema.kbJobs;

/** 测试里替换抓网页的实现 */
export const inboxDeps: { fetchPage: (url: string) => Promise<FetchedPage> } = { fetchPage: (url) => fetchPage(url) };

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const TEXT_TYPES = new Set(["text/markdown", "text/plain", "text/x-markdown"]);

/** kbInboxInput 要求 text 或 url；只传文件时也合法，所以另做一份不带这条规则的 */
const inboxFields = z.object(kbInboxInput.shape);

/** 资源响应头：附件只给登录用户，不让浏览器把它当网页执行（svg 里可以有脚本） */
const ASSET_HEADERS = {
  "cache-control": "private, max-age=300",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
};

function fileKind(f: File): { kind: "text" } | { kind: "image"; ext: string } | null {
  const mime = f.type.split(";")[0]!.trim().toLowerCase();
  if (IMAGE_EXT[mime]) return { kind: "image", ext: IMAGE_EXT[mime] };
  if (TEXT_TYPES.has(mime)) return { kind: "text" };
  // 有些客户端给 .md 报 application/octet-stream 或空类型
  if ((!mime || mime === "application/octet-stream") && /\.(md|markdown|txt)$/i.test(f.name)) return { kind: "text" };
  return null;
}

const boolField = (v: unknown) => (v === "true" || v === "1" || v === "on" ? true : v === "false" || v === "0" || v === "off" ? false : v);
const strField = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

async function readInbox(c: import("hono").Context<AppEnv>): Promise<{ input: z.infer<typeof inboxFields>; file: File | null }> {
  const type = c.req.header("content-type") ?? "";
  if (/^multipart\/form-data|^application\/x-www-form-urlencoded/i.test(type)) {
    let body: Record<string, string | File | (string | File)[]>;
    try {
      body = await c.req.parseBody({ all: true });
    } catch {
      throw badRequest("表单解析失败");
    }
    const one = (k: string) => (Array.isArray(body[k]) ? (body[k] as unknown[])[0] : body[k]);
    const f = one("file");
    const input = parseInput(inboxFields, {
      title: strField(one("title")),
      text: strField(one("text")),
      url: strField(one("url")),
      digest: one("digest") === undefined || one("digest") === "" ? undefined : boolField(one("digest")),
      clientId: strField(one("clientId")),
    });
    return { input, file: f instanceof File ? f : null };
  }
  return { input: parseInput(kbInboxInput, await readJson(c)), file: null };
}

const firstLine = (s: string) => s.split("\n").map((l) => l.replace(/^#+\s*/, "").trim()).find(Boolean)?.slice(0, 80) ?? "";
const fileStem = (name: string) => name.replace(/\.[^.]+$/, "");

export function kbRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();

  r.use("/kb/*", async (c, next) => {
    if (!ctx.kb) return c.json({ error: "知识库未配置" }, 503);
    await next();
  });
  const kb = () => ctx.kb as KbService;

  r.get("/kb/tree", async (c) => c.json(await kb().tree()));

  r.get("/kb/file", async (c) => {
    const { path } = parseInput(kbPathQuery, queryObject(c));
    if (!/\.md$/i.test(path)) throw badRequest("只能读取 .md 文件，附件用 /api/kb/asset");
    const file = await kb().file(path);
    if (!file) throw notFound("文件");
    return c.json(file);
  });

  r.get("/kb/asset", async (c) => {
    const { path } = parseInput(kbPathQuery, queryObject(c));
    const a = await kb().asset(path);
    if (!a) throw notFound("文件");
    return new Response(a.bytes, { headers: { "content-type": a.contentType, ...ASSET_HEADERS } });
  });

  r.get("/kb/search", async (c) => {
    const q = parseInput(kbSearchQuery, queryObject(c));
    return c.json(await kb().search(q.q, q.limit ?? 20));
  });

  r.post("/kb/sync", async (c) => c.json(await kb().sync()));

  r.post(
    "/kb/inbox",
    // 文件 10MB，加上表单其他字段留点余量
    bodyLimit({ maxSize: MAX_FILE_BYTES + 1024 * 1024, onError: (c) => c.json({ error: "请求体太大（文件最大 10MB）" }, 413) }),
    async (c) => {
      const { input, file } = await readInbox(c);
      if (!input.text && !input.url && !file) throw badRequest("text、url、file 至少给一个");
      const auth = c.get("auth");
      if (input.clientId) {
        const existing = getKbJobByClientId(input.clientId);
        if (existing) return c.json(existing, 200);
      }

      // 1. 整理原稿内容（抓网页在锁外做）
      let content: InboxContent;
      let pageTitle: string | null = null;
      let fetchError: string | null = null;
      let url = input.url ?? null;
      if (file) {
        if (file.size > MAX_FILE_BYTES) throw badRequest("文件最大 10MB");
        const kind = fileKind(file);
        if (!kind) throw badRequest("只支持 markdown、纯文本和 png/jpeg/webp 图片");
        if (kind.kind === "image") {
          content = { kind: "image", bytes: new Uint8Array(await file.arrayBuffer()), ext: kind.ext, text: input.text };
        } else {
          const up = splitUploaded(await file.text());
          const text = input.text ? `${input.text.trim()}\n\n${up.body}` : up.body;
          content = { kind: "text", text, frontmatter: up.frontmatter };
        }
      } else {
        let text = input.text?.trim() ?? "";
        if (url) {
          try {
            const page = await inboxDeps.fetchPage(url);
            url = page.url;
            pageTitle = page.title;
            text = [text, `> 来源：<${page.url}>`, page.text].filter(Boolean).join("\n\n");
          } catch (err) {
            if (err instanceof FetchBlockedError) throw badRequest(err.message);
            fetchError = err instanceof Error ? err.message : String(err);
            text = [text, `> 来源：<${url}>`, `> 抓取失败：${fetchError}`].filter(Boolean).join("\n\n");
          }
        }
        content = { kind: "text", text };
      }
      const title =
        input.title?.trim() ||
        pageTitle ||
        (file ? fileStem(file.name) : "") ||
        firstLine(input.text ?? "") ||
        (url ? new URL(url).hostname : "") ||
        "未命名";

      // 2. 保存原稿并提交
      const now = ctx.now();
      const saved = await saveInbox(kb(), now, ctx.config.timeZone, { title, machineName: auth.machine.name, url, fetchError, content });

      // 3. 记任务
      const digest = input.digest !== false;
      const ts = nowIso(ctx);
      const row = {
        id: crypto.randomUUID(),
        status: digest ? ("queued" as const) : ("done" as const),
        rawPath: saved.rawPath,
        title: saved.title,
        changedPaths: digest ? [] : [saved.rawPath],
        commit: saved.commit,
        error: null,
        machineId: auth.machine.id,
        clientId: input.clientId ?? null,
        finishedAt: digest ? null : ts,
        createdAt: ts,
        updatedAt: ts,
      };
      try {
        ctx.db.insert(jobs).values(row).run();
      } catch (err) {
        // 同一个 clientId 并发提交：返回先到的那一条
        const existing = input.clientId ? getKbJobByClientId(input.clientId) : null;
        if (existing) return c.json(existing, 200);
        throw err;
      }
      const res = c.json(getKbJob(ctx.db, row.id), 201);
      if (digest) ctx.background.run(() => runKbJob(ctx, row.id));
      return res;
    },
  );

  r.get("/kb/jobs", (c) => {
    const q = parseInput(listKbJobsQuery, queryObject(c));
    return c.json(listKbJobs(ctx.db, q));
  });

  r.get("/kb/jobs/:id", (c) => {
    const job = getKbJob(ctx.db, c.req.param("id"));
    if (!job) throw notFound("任务");
    return c.json(job);
  });

  r.post("/kb/jobs/:id/retry", (c) => {
    const id = c.req.param("id");
    const job = getKbJob(ctx.db, id);
    if (!job) throw notFound("任务");
    if (job.status !== "failed") throw new HttpError(409, "只能重试失败的任务");
    ctx.db
      .update(jobs)
      .set({ status: "queued", error: null, finishedAt: null, updatedAt: nowIso(ctx) })
      .where(eq(jobs.id, id))
      .run();
    const res = c.json(getKbJob(ctx.db, id));
    ctx.background.run(() => runKbJob(ctx, id));
    return res;
  });

  function getKbJobByClientId(clientId: string) {
    const row = ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.clientId, clientId)).get();
    return row ? getKbJob(ctx.db, row.id) : null;
  }

  return r;
}
