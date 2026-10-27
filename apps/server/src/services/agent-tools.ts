// 服务器端 agent 的知识库工具（不走 MCP，直接调 KbService）。
// 对话里每次写入单独一个事务；消化任务里用调用方给的 writer，全部改动一次提交。
import { kbAreaOf, type KbArea } from "@life/shared";
import type { KbService, KbWriter } from "./kb-types.ts";
import type { LlmTool } from "./llm.ts";

export interface AgentTool {
  def: LlmTool;
  run(input: Record<string, unknown>): Promise<string>;
}

/** kb_read 一次最多返回的正文字数 */
export const KB_READ_MAX = 20_000;
const KB_LIST_DEFAULT = 200;

function str(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`参数 ${key} 必填，应为字符串`);
  return v;
}

function optStr(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === "string" && v.trim() ? v : undefined;
}

function optInt(input: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error(`参数 ${key} 应为 ${min}-${max} 的整数`);
  return v;
}

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });

/** 服务器写的 wiki 页：frontmatter 里补 by: server-agent，并把 reviewed 置 false（index.md、log.md 除外） */
export function markServerWritten(path: string, content: string): string {
  if (!path.startsWith("wiki/") || !path.endsWith(".md") || /^wiki\/(index|log)\.md$/.test(path)) return content;
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/);
  if (!m) return `---\nby: server-agent\nreviewed: false\n---\n\n${content}`;
  let fm = m[1]!;
  if (!/^by:/m.test(fm)) fm += "\nby: server-agent";
  fm = /^reviewed:/m.test(fm) ? fm.replace(/^reviewed:.*$/m, "reviewed: false") : `${fm}\nreviewed: false`;
  return `---\n${fm}\n---${m[2]}${content.slice(m[0].length)}`;
}

export function kbReadTools(kb: KbService): AgentTool[] {
  return [
    {
      def: {
        name: "kb_list",
        description: "列出知识库（vault）里的文件：路径、标题、类型、更新日期。可按区域（wiki/raw/other）或路径前缀过滤。",
        inputSchema: schema({
          area: { type: "string", enum: ["wiki", "raw", "other"], description: "只看某个区域" },
          prefix: { type: "string", description: "路径前缀，例如 wiki/concepts/" },
          limit: { type: "integer", minimum: 1, maximum: 1000, description: `默认 ${KB_LIST_DEFAULT}` },
        }),
      },
      async run(input) {
        const area = optStr(input, "area") as KbArea | undefined;
        const prefix = optStr(input, "prefix");
        const limit = optInt(input, "limit", 1, 1000) ?? KB_LIST_DEFAULT;
        const all = (await kb.tree()).entries.filter(
          (e) => (!area || e.area === area) && (!prefix || e.path.startsWith(prefix)),
        );
        if (!all.length) return "（没有匹配的文件）";
        const lines = all
          .slice(0, limit)
          .map((e) => `- ${e.path} · ${e.title}${e.type ? ` · ${e.type}` : ""}${e.isAsset ? " · 附件" : ""} · ${e.updatedAt.slice(0, 10)}`);
        if (all.length > limit) lines.push(`……共 ${all.length} 个，只列了前 ${limit} 个；用 prefix 缩小范围`);
        return lines.join("\n");
      },
    },
    {
      def: {
        name: "kb_search",
        description: "全文搜索知识库，返回命中的文件和片段（命中词用 [[[ ]]] 包住）。",
        inputSchema: schema(
          {
            q: { type: "string", description: "关键词，3 个字以上效果最好" },
            limit: { type: "integer", minimum: 1, maximum: 50, description: "默认 10" },
          },
          ["q"],
        ),
      },
      async run(input) {
        const hits = await kb.search(str(input, "q"), optInt(input, "limit", 1, 50) ?? 10);
        if (!hits.length) return "（没有搜到）";
        return hits.map((h) => `- ${h.entry.path} · ${h.entry.title}\n  ${h.snippet.replace(/\s+/g, " ")}`).join("\n");
      },
    },
    {
      def: {
        name: "kb_read",
        description: `读一个 markdown 文件：frontmatter、正文、出链、反链。正文超过 ${KB_READ_MAX} 字时截断，用 offset 继续读。`,
        inputSchema: schema(
          {
            path: { type: "string", description: "vault 相对路径，例如 wiki/index.md" },
            offset: { type: "integer", minimum: 0, description: "从正文第几个字开始，默认 0" },
          },
          ["path"],
        ),
      },
      async run(input) {
        const path = str(input, "path");
        const offset = optInt(input, "offset", 0, Number.MAX_SAFE_INTEGER) ?? 0;
        const f = await kb.file(path);
        if (!f) throw new Error(`文件不存在：${path}`);
        const body = f.body.slice(offset, offset + KB_READ_MAX);
        const fm = Object.keys(f.frontmatter).length ? JSON.stringify(f.frontmatter) : "（无）";
        const parts = [
          `# ${f.entry.title}`,
          `路径：${f.entry.path} · 更新：${f.entry.updatedAt.slice(0, 10)}`,
          `frontmatter：${fm}`,
          "---",
          body,
        ];
        if (offset + KB_READ_MAX < f.body.length) {
          parts.push(`\n（正文共 ${f.body.length} 字，这里是 ${offset}-${offset + body.length}，用 offset=${offset + body.length} 继续读。` +
            "没读全之前不要用 kb_write 覆盖这个文件，追加用 kb_append）");
        }
        parts.push("---");
        if (f.outLinks.length) parts.push(`出链：${f.outLinks.map((l) => (l.path ? `[[${l.target}]]→${l.path}` : `[[${l.target}]]（不存在）`)).join("、")}`);
        if (f.backlinks.length) parts.push(`反链：${f.backlinks.map((e) => `${e.title}（${e.path}）`).join("、")}`);
        return parts.join("\n");
      },
    },
  ];
}

/** 写工具。transact(desc, fn) 决定事务边界：对话里每次一个事务，消化里共用同一个 writer */
export function kbWriteTools(
  kb: KbService,
  transact: (desc: string, fn: (w: KbWriter) => Promise<void>) => Promise<string>,
  opts: { move?: boolean } = {},
): AgentTool[] {
  const tools: AgentTool[] = [
    {
      def: {
        name: "kb_write",
        description:
          "写一个文件（整文件覆盖）。wiki/ 可新建和修改，raw/ 只能新建，其他目录只读。改已有文件前先 kb_read 读全，保留原有内容；往 log.md 这类文件加内容用 kb_append。",
        inputSchema: schema(
          {
            path: { type: "string", description: "vault 相对路径" },
            content: { type: "string", description: "完整文件内容（含 frontmatter）" },
          },
          ["path", "content"],
        ),
      },
      async run(input) {
        const path = str(input, "path");
        const content = input.content;
        if (typeof content !== "string") throw new Error("参数 content 必填，应为字符串");
        return transact(`kb_write ${path}`, (w) => w.write(path, markServerWritten(path, content)));
      },
    },
    {
      def: {
        name: "kb_append",
        description: "在文件末尾追加内容（不存在就新建）。只能用于 wiki/，例如 wiki/log.md。",
        inputSchema: schema(
          {
            path: { type: "string", description: "vault 相对路径" },
            content: { type: "string", description: "要追加的内容" },
          },
          ["path", "content"],
        ),
      },
      async run(input) {
        const path = str(input, "path");
        const content = str(input, "content");
        if (kbAreaOf(path) !== "wiki") throw new Error("kb_append 只能用于 wiki/ 下的文件");
        return transact(`kb_append ${path}`, async (w) => {
          const old = await kb.asset(path);
          const prev = old ? new TextDecoder().decode(old.bytes) : "";
          const sep = prev && !prev.endsWith("\n") ? "\n" : "";
          await w.write(path, prev + sep + content + (content.endsWith("\n") ? "" : "\n"));
        });
      },
    },
  ];
  if (opts.move) {
    tools.push({
      def: {
        name: "kb_move",
        description: "移动原稿：只允许把 raw/inbox/ 下的文件移到 raw/ 的其他子目录（消化完归档）。",
        inputSchema: schema(
          {
            from: { type: "string", description: "raw/inbox/... 原路径" },
            to: { type: "string", description: "raw/<子目录>/... 新路径" },
          },
          ["from", "to"],
        ),
      },
      async run(input) {
        const from = str(input, "from");
        const to = str(input, "to");
        return transact(`kb_move ${from} → ${to}`, (w) => w.move(from, to));
      },
    });
  }
  return tools;
}
