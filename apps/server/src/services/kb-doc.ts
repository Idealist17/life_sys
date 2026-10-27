// markdown 文件的 frontmatter、标题解析。YAML 用 Bun 内置的 Bun.YAML。
import { YAML } from "bun";

export interface ParsedDoc {
  frontmatter: Record<string, unknown>;
  body: string;
}

/** 拆出开头的 --- YAML ---；解析失败时 frontmatter 为 {}，正文照常返回 */
export function parseDoc(text: string): ParsedDoc {
  const src = text.startsWith("﻿") ? text.slice(1) : text;
  const lines = src.split("\n");
  if (lines[0]?.replace(/\r$/, "") !== "---") return { frontmatter: {}, body: src };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]!.replace(/\r$/, "");
    if (l === "---" || l === "...") {
      end = i;
      break;
    }
  }
  if (end === -1) return { frontmatter: {}, body: src };
  const yaml = lines.slice(1, end).join("\n");
  const body = lines.slice(end + 1).join("\n");
  return { frontmatter: parseYamlObject(yaml), body };
}

function parseYamlObject(yaml: string): Record<string, unknown> {
  if (!yaml.trim()) return {};
  try {
    const v = YAML.parse(yaml);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    // 过一遍 JSON，去掉 Infinity、Date 之类 JSON 表示不了的值
    return JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const baseName = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

/** frontmatter.title → 第一个 # 标题 → 文件名（去扩展名） */
export function titleOf(path: string, doc: ParsedDoc | null): string {
  if (doc) {
    const t = doc.frontmatter.title;
    if ((typeof t === "string" && t.trim()) || typeof t === "number") return String(t).trim();
    const h = doc.body.match(/^# +(.+?)\s*#*\s*$/m);
    if (h?.[1]?.trim()) return h[1].trim();
  }
  return baseName(path);
}

export function typeOf(doc: ParsedDoc | null): string | null {
  const t = doc?.frontmatter.type;
  return typeof t === "string" && t.trim() ? t.trim() : null;
}

/** 写 frontmatter：每个值用 JSON 表示（JSON 是 YAML 的子集），不依赖 YAML 序列化细节 */
export function renderFrontmatter(fm: Record<string, unknown>): string {
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${/^[A-Za-z_][\w-]*$/.test(k) ? k : JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n`;
}
