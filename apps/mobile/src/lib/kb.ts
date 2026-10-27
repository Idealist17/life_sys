// 知识库界面用的纯函数：目录树排序分组、搜索片段高亮、应用内链接。
import { wikilinksToMarkdown, type KbEntry } from "@life/shared";

/** 应用内链接 scheme。react-native-marked 只认 [a-z]+: 形式的 scheme，所以不能带横线或数字 */
export const KB_SCHEME = "lifekb:";
export const ASSET_SCHEME = "lifeasset:";

const AREA_ORDER = { wiki: 0, raw: 1, other: 2 } as const;
export const AREA_LABEL = { wiki: "wiki 整理稿", raw: "raw 原稿", other: "其他" } as const;

export interface TreeSection {
  area: KbEntry["area"];
  title: string;
  /** 按目录分组，目录按路径排序 */
  groups: { dir: string; entries: KbEntry[] }[];
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

/** wiki → raw → other；每区内按目录分组，组内按标题排序。附件（图片等）不进目录树 */
export function buildTree(entries: readonly KbEntry[], opts: { includeAssets?: boolean } = {}): TreeSection[] {
  const byArea = new Map<KbEntry["area"], Map<string, KbEntry[]>>();
  for (const e of entries) {
    if (e.isAsset && !opts.includeAssets) continue;
    let dirs = byArea.get(e.area);
    if (!dirs) byArea.set(e.area, (dirs = new Map()));
    const d = dirOf(e.path);
    const list = dirs.get(d) ?? [];
    list.push(e);
    dirs.set(d, list);
  }
  return [...byArea.entries()]
    .sort((a, b) => AREA_ORDER[a[0]] - AREA_ORDER[b[0]])
    .map(([area, dirs]) => ({
      area,
      title: AREA_LABEL[area],
      groups: [...dirs.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([dir, list]) => ({
          dir,
          entries: list.slice().sort((a, b) => a.title.localeCompare(b.title, "zh-Hans-CN")),
        })),
    }));
}

export interface SnippetPart {
  text: string;
  hit: boolean;
}

/** 把 `前文[[[命中]]]后文` 切成片段，hit=true 的高亮显示。不配对的标记原样当普通文本 */
export function splitSnippet(snippet: string): SnippetPart[] {
  const out: SnippetPart[] = [];
  let rest = snippet;
  while (rest) {
    const open = rest.indexOf("[[[");
    if (open === -1) break;
    const close = rest.indexOf("]]]", open + 3);
    if (close === -1) break;
    if (open > 0) out.push({ text: rest.slice(0, open), hit: false });
    const hit = rest.slice(open + 3, close);
    if (hit) out.push({ text: hit, hit: true });
    rest = rest.slice(close + 3);
  }
  if (rest) out.push({ text: rest, hit: false });
  return out;
}

/** 应用内链接：lifekb:<encoded path>#<heading> */
export function kbHref(path: string, heading: string | null): string {
  return `${KB_SCHEME}${encodeURIComponent(path)}${heading ? `#${encodeURIComponent(heading)}` : ""}`;
}

export function assetHref(path: string): string {
  return `${ASSET_SCHEME}${encodeURIComponent(path)}`;
}

/** 解析渲染器交回的 href：站内文件、附件，或外部链接 */
export function parseHref(
  href: string,
): { kind: "kb"; path: string; heading: string | null } | { kind: "asset"; path: string } | { kind: "external"; url: string } {
  const dec = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  if (href.startsWith(KB_SCHEME)) {
    const rest = href.slice(KB_SCHEME.length);
    const i = rest.indexOf("#");
    return i === -1
      ? { kind: "kb", path: dec(rest), heading: null }
      : { kind: "kb", path: dec(rest.slice(0, i)), heading: dec(rest.slice(i + 1)) || null };
  }
  if (href.startsWith(ASSET_SCHEME)) return { kind: "asset", path: dec(href.slice(ASSET_SCHEME.length)) };
  return { kind: "external", url: href };
}

/** 文件里普通 markdown 相对链接 / 图片（../x.md、assets/a.png）按当前文件目录解析成 vault 路径 */
export function resolveRelative(fromPath: string, rel: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(rel) || rel.startsWith("#")) return null;
  const clean = rel.split("#")[0]!.split("?")[0]!;
  const dec = (() => {
    try {
      return decodeURIComponent(clean);
    } catch {
      return clean;
    }
  })();
  const parts = dec.startsWith("/") ? [] : dirOf(fromPath).split("/").filter(Boolean);
  for (const seg of dec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

const MD_LINK = /(!?)\[([^\]\n]*)\]\((<[^>\n]*>|[^)\s]+)((?:\s+"[^"\n]*")?)\)/g;

/**
 * 普通 markdown 链接 / 图片里的相对路径 → lifekb: / lifeasset:。
 * 先按当前文件目录解析，找不到再按 vault 根解析；都找不到就原样保留。代码块里的不动。
 */
export function rewriteRelativeLinks(md: string, fromPath: string, allPaths: readonly string[]): string {
  const known = new Set(allPaths);
  const rewrite = (chunk: string) =>
    chunk.replace(MD_LINK, (all, bang: string, label: string, rawHref: string, title: string) => {
      const href = rawHref.startsWith("<") ? rawHref.slice(1, -1) : rawHref;
      const candidates = [resolveRelative(fromPath, href), resolveRelative("", href)];
      const hit = candidates.find((c): c is string => !!c && known.has(c));
      if (!hit) return all;
      const heading = href.includes("#") ? href.slice(href.indexOf("#") + 1) : null;
      const target = /\.md$/i.test(hit) ? kbHref(hit, heading) : assetHref(hit);
      return `${bang}[${label}](<${target}>${title})`;
    });
  // 奇数段是 ``` 代码块
  return md
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => (i % 2 === 1 ? part : rewrite(part)))
    .join("");
}

/** 正文 → 可交给渲染器的 markdown：[[双链]] 换成 lifekb:，嵌入图片换成 lifeasset:，相对链接也换 */
export function bodyToMarkdown(body: string, allPaths: readonly string[], fromPath = ""): string {
  const withWiki = wikilinksToMarkdown(body, allPaths, kbHref, assetHref);
  return rewriteRelativeLinks(withWiki, fromPath, allPaths);
}
