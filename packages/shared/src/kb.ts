// 知识库（vault，git 仓库 life_vault）的 API 契约和纯函数。服务器、网页、手机共用。
import { z } from "zod";
import { clientId } from "./schemas.ts";

// ---------- 实体 ----------

/** 文件所在区域：wiki 整理稿（agent 维护）、raw 原稿（只读）、other（plans、career 等） */
export const kbArea = z.enum(["wiki", "raw", "other"]);
export type KbArea = z.infer<typeof kbArea>;

export interface KbEntry {
  /** vault 相对路径，用 / 分隔，例如 wiki/concepts/三层能力.md */
  path: string;
  /** frontmatter.title → 第一个 # 标题 → 文件名（去扩展名） */
  title: string;
  area: KbArea;
  /** frontmatter.type（source / concept …），没有为 null */
  type: string | null;
  /** 最后一次提交时间（ISO），没提交过用文件 mtime */
  updatedAt: string;
  size: number;
  /** markdown 以外的文件（图片等） */
  isAsset: boolean;
}

export interface KbTree {
  entries: KbEntry[];
  /** 服务器克隆的 HEAD 提交，未初始化时 null */
  head: string | null;
  lastSyncAt: string | null;
  /** 最近一次同步失败的错误，成功后清空 */
  syncError: string | null;
}

export interface KbLink {
  /** [[...]] 里的原文（不含别名和 #标题） */
  target: string;
  /** 解析到的 vault 相对路径，找不到为 null */
  path: string | null;
}

export interface KbFile {
  entry: KbEntry;
  /** YAML frontmatter 解析结果，没有为 {} */
  frontmatter: Record<string, unknown>;
  /** 去掉 frontmatter 的正文 */
  body: string;
  outLinks: KbLink[];
  /** 链接到本文件的其他文件 */
  backlinks: KbEntry[];
}

export interface KbSearchHit {
  entry: KbEntry;
  /** 命中片段，命中词用 [[[ ]]] 包住，客户端自己高亮 */
  snippet: string;
}

export const kbJobStatus = z.enum(["queued", "running", "done", "failed"]);
export type KbJobStatus = z.infer<typeof kbJobStatus>;

export interface KbJob {
  id: string;
  status: KbJobStatus;
  /** 投喂后保存的原稿路径 */
  rawPath: string;
  title: string;
  /** 本次消化新建或修改的文件 */
  changedPaths: string[];
  /** 消化后的提交 */
  commit: string | null;
  error: string | null;
  machineName: string;
  clientId: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

// ---------- 输入 ----------

export const kbPathQuery = z.object({ path: z.string().min(1).max(500) });

export const kbSearchQuery = z.object({
  q: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * POST /api/kb/inbox 的 JSON 形式。text 和 url 至少给一个。
 * multipart 形式字段相同，另加 file（text/markdown、text/plain、image/png、image/jpeg、image/webp，≤10MB）。
 */
export const kbInboxInput = z
  .object({
    title: z.string().max(200).optional(),
    text: z.string().max(500_000).optional(),
    url: z.string().url().max(2000).optional(),
    /** 是否立即让服务器 agent 消化，默认 true */
    digest: z.boolean().optional(),
    clientId: clientId.optional(),
  })
  .refine((v) => v.text || v.url, { message: "text 和 url 至少给一个" });
export type KbInboxInput = z.infer<typeof kbInboxInput>;

export const listKbJobsQuery = z.object({
  status: kbJobStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

// ---------- 纯函数 ----------

const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;

export interface ParsedWikilink {
  /** 整段原文，例如 [[三层能力|能力]] */
  raw: string;
  /** 目标，例如 三层能力 或 raw/chats/xxx */
  target: string;
  heading: string | null;
  alias: string | null;
  /** ![[...]] 嵌入 */
  embed: boolean;
  index: number;
}

/** 找出正文里所有 [[链接]]，支持 [[目标#标题|别名]] 和 ![[嵌入]] */
export function parseWikilinks(body: string): ParsedWikilink[] {
  const out: ParsedWikilink[] = [];
  for (const m of body.matchAll(WIKILINK)) {
    const inner = m[2]!;
    const [left, alias = null] = splitOnce(inner, "|");
    const [target, heading = null] = splitOnce(left, "#");
    if (!target.trim()) continue;
    out.push({ raw: m[0], target: target.trim(), heading, alias, embed: m[1] === "!", index: m.index! });
  }
  return out;
}

function splitOnce(s: string, sep: string): [string, string | null] {
  const i = s.indexOf(sep);
  return i === -1 ? [s, null] : [s.slice(0, i), s.slice(i + 1)];
}

const stripMd = (p: string) => p.replace(/\.md$/i, "");
const baseName = (p: string) => stripMd(p.slice(p.lastIndexOf("/") + 1));

/**
 * 按 Obsidian 的规则把链接目标解析成 vault 相对路径：
 * 含 / 的按路径匹配（可省略 .md）；否则按文件名匹配，重名时取路径最短的，再按字典序。
 */
export function resolveWikilink(target: string, paths: readonly string[]): string | null {
  const t = target.replace(/^\/+/, "");
  if (t.includes("/")) {
    const want = stripMd(t);
    return paths.find((p) => stripMd(p) === want) ?? null;
  }
  const want = stripMd(t);
  const hits = paths.filter((p) => baseName(p) === want);
  if (!hits.length) return null;
  return [...hits].sort((a, b) => a.length - b.length || a.localeCompare(b))[0]!;
}

/**
 * 把 [[双链]] 换成普通 markdown 链接，交给任何 markdown 渲染器显示。
 * href(path) 决定链接形式（网页 /kb/...，手机自定义 scheme）。找不到目标的显示成 `[[目标]]` 原样文本加删除线提示由客户端决定，这里输出 `~~目标~~`。
 * ![[图片]] 嵌入换成 markdown 图片，src 用 assetHref(path)。
 */
export function wikilinksToMarkdown(
  body: string,
  paths: readonly string[],
  href: (path: string, heading: string | null) => string,
  assetHref: (path: string) => string = (p) => href(p, null),
): string {
  const links = parseWikilinks(body);
  if (!links.length) return body;
  let out = "";
  let last = 0;
  for (const l of links) {
    out += body.slice(last, l.index);
    last = l.index + l.raw.length;
    const path = resolveWikilink(l.target, paths);
    const label = (l.alias ?? (l.heading ? `${l.target}#${l.heading}` : l.target)).replace(/[\[\]]/g, "");
    if (!path) out += `~~${label}~~`;
    else if (l.embed && !/\.md$/i.test(path)) out += `![${label}](<${assetHref(path)}>)`;
    else out += `[${label}](<${href(path, l.heading)}>)`;
  }
  return out + body.slice(last);
}

/** vault 相对路径的区域 */
export function kbAreaOf(path: string): KbArea {
  if (path.startsWith("wiki/")) return "wiki";
  if (path.startsWith("raw/")) return "raw";
  return "other";
}
