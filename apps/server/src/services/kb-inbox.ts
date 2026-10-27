// 投喂和消化任务：原稿存进 raw/inbox/（先提交一次，后面失败也不丢），再按需排队给服务器 agent 消化。
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import type { KbJob, KbJobStatus } from "@life/shared";
import type { Ctx } from "../context.ts";
import { type Db, schema } from "../db/index.ts";
import { machineNames } from "./mappers.ts";
import { parseDoc, renderFrontmatter } from "./kb-doc.ts";
import type { KbService } from "./kb-types.ts";

const jobs = schema.kbJobs;
type JobRow = typeof jobs.$inferSelect;

export const NO_DIGEST_ERROR = "服务器没有配置消化模型";
export const RESTART_ERROR = "服务重启中断";

export function toKbJob(r: JobRow, names: Map<string, string>): KbJob {
  return {
    id: r.id,
    status: r.status,
    rawPath: r.rawPath,
    title: r.title,
    changedPaths: r.changedPaths,
    commit: r.commit,
    error: r.error,
    machineName: names.get(r.machineId) ?? "",
    clientId: r.clientId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    finishedAt: r.finishedAt,
  };
}

export function getKbJob(db: Db, id: string): KbJob | null {
  const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
  return row ? toKbJob(row, machineNames(db)) : null;
}

export function listKbJobs(db: Db, q: { status?: KbJobStatus; limit?: number }): KbJob[] {
  const conds: Array<SQL | undefined> = [];
  if (q.status) conds.push(eq(jobs.status, q.status));
  const names = machineNames(db);
  return db
    .select()
    .from(jobs)
    .where(and(...conds))
    .orderBy(desc(jobs.createdAt))
    .limit(q.limit ?? 50)
    .all()
    .map((r) => toKbJob(r, names));
}

/** 启动时调用：上次进程留下的 running / queued 任务没人会接着跑了，标为失败，可以手动重试 */
export function recoverKbJobs(db: Db, now: Date = new Date()): number {
  const ts = now.toISOString();
  return db
    .update(jobs)
    .set({ status: "failed", error: RESTART_ERROR, updatedAt: ts, finishedAt: ts })
    .where(inArray(jobs.status, ["running", "queued"]))
    .returning({ id: jobs.id })
    .all().length;
}

function setJob(ctx: Ctx, id: string, patch: Partial<JobRow>) {
  ctx.db.update(jobs).set({ ...patch, updatedAt: ctx.now().toISOString() }).where(eq(jobs.id, id)).run();
}

/** 跑一个消化任务（后台）。不抛错，结果写回 kb_jobs */
export async function runKbJob(ctx: Ctx, id: string) {
  const row = ctx.db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (!row) return;
  const fail = (error: string) => setJob(ctx, id, { status: "failed", error, finishedAt: ctx.now().toISOString() });
  const kb = ctx.kb;
  const digest = ctx.digest;
  if (!kb) return fail("知识库未配置");
  if (!digest) return fail(NO_DIGEST_ERROR);
  setJob(ctx, id, { status: "running", error: null, finishedAt: null });
  try {
    const input = { jobId: id, rawPath: row.rawPath, title: row.title };
    const res = await kb.transaction(`ingest | ${oneLine(row.title)}`, (w) => digest(input, w));
    setJob(ctx, id, { status: "done", changedPaths: res.touched, commit: res.commit, error: null, finishedAt: ctx.now().toISOString() });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

// ---------- 投喂保存 ----------

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** 文件名用的 slug：保留中日韩文字、字母、数字，其他换成 -，最长 60 字 */
export function slugify(s: string): string {
  const slug = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return [...slug].slice(0, 60).join("").replace(/-+$/, "") || "untitled";
}

/** 配置时区下的日期 YYYY-MM-DD（文件名用，不按"一天的分界小时"偏移） */
export function dateIn(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export type InboxContent =
  | { kind: "text"; text: string; frontmatter?: Record<string, unknown> }
  | { kind: "image"; bytes: Uint8Array; ext: string; text?: string };

export interface InboxSave {
  title: string;
  machineName: string;
  url?: string | null;
  /** 抓网页失败的原因：原稿照样保存，只记链接 */
  fetchError?: string | null;
  content: InboxContent;
}

/** 在一个 kb 事务里保存原稿，返回 raw/inbox/ 下的路径和提交 */
export async function saveInbox(kb: KbService, now: Date, timeZone: string, input: InboxSave) {
  const date = dateIn(now, timeZone);
  const base = `${date}-${slugify(input.title)}`;
  const title = oneLine(input.title).slice(0, 200);
  let rawPath = "";
  const res = await kb.transaction(`inbox | ${title}`, async (w) => {
    const c = input.content;
    // 找一个没人用过的名字：-2、-3 …
    let name = base;
    for (let i = 2; ; i++) {
      const taken =
        (await kb.asset(`raw/inbox/${name}.md`)) !== null ||
        (c.kind === "image" && (await kb.asset(`raw/assets/${name}.${c.ext}`)) !== null);
      if (!taken) break;
      if (i > 1000) throw new Error("同名原稿太多");
      name = `${base}-${i}`;
    }
    rawPath = `raw/inbox/${name}.md`;
    const fm: Record<string, unknown> = {
      ...(c.kind === "text" ? c.frontmatter : undefined),
      title,
      source: input.machineName,
      url: input.url ?? undefined,
      fetchError: input.fetchError ?? undefined,
      createdAt: now.toISOString(),
    };
    let body: string;
    if (c.kind === "image") {
      const assetPath = `raw/assets/${name}.${c.ext}`;
      await w.write(assetPath, c.bytes);
      fm.asset = assetPath;
      body = `![[${assetPath}]]\n${c.text ? `\n${c.text.trim()}\n` : ""}`;
    } else {
      body = c.text.endsWith("\n") ? c.text : `${c.text}\n`;
    }
    await w.write(rawPath, `${renderFrontmatter(fm)}\n${body}`);
  });
  return { rawPath, commit: res.commit, title };
}

/** 上传的 markdown 自带 frontmatter 时拆开，合并进原稿的 frontmatter */
export function splitUploaded(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const doc = parseDoc(text);
  return { frontmatter: doc.frontmatter, body: doc.body.replace(/^\n+/, "") };
}
