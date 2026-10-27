// 知识库页面用的纯函数：路径 ↔ URL、目录树、搜索片段高亮。wikilink 解析在 @life/shared。
import type { KbArea, KbEntry } from "@life/shared";

/** vault 相对路径 → 网页路由。逐段编码，保留 / */
export function kbHref(path: string, heading?: string | null): string {
  const p = path.split("/").map(encodeURIComponent).join("/");
  return `/kb/${p}${heading ? `#${encodeURIComponent(heading)}` : ""}`;
}

/** 附件（图片等）的原始字节，走鉴权 cookie */
export function kbAssetHref(path: string): string {
  return `/api/kb/asset?path=${encodeURIComponent(path)}`;
}

/** 普通链接打开的地址：markdown 进页面，附件直接打开 */
export function kbEntryHref(entry: Pick<KbEntry, "path" | "isAsset">): string {
  return entry.isAsset ? kbAssetHref(entry.path) : kbHref(entry.path);
}

export const isMarkdownPath = (p: string) => /\.md$/i.test(p);
export const isImagePath = (p: string) => /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(p);

/**
 * 正文里普通 markdown 的相对链接（例如 `[x](../concepts/a.md)`、`![](assets/a.png)`）
 * 按当前文件所在目录解析成 vault 路径。外部链接、锚点、站内绝对路径原样返回 null。
 */
export function resolveRelative(fromPath: string, url: string): string | null {
  if (!url || url.startsWith("#") || url.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(url)) return null;
  const [raw] = url.split(/[?#]/);
  let target: string;
  try {
    target = decodeURIComponent(raw!);
  } catch {
    target = raw!;
  }
  const parts = fromPath.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

// ---------- 目录树 ----------

export interface KbFolder {
  /** 文件夹的 vault 路径，例如 wiki/concepts；区域根为 wiki / raw / "" */
  path: string;
  name: string;
  folders: KbFolder[];
  files: KbEntry[];
}

export const AREA_ORDER: KbArea[] = ["wiki", "raw", "other"];
export const AREA_LABELS: Record<KbArea, string> = { wiki: "整理稿 wiki", raw: "原稿 raw", other: "其他" };

const byName = new Intl.Collator("zh-CN", { numeric: true });

/** 按区域分组建树。wiki、raw 的根就是同名目录，other 的根是 vault 根目录 */
export function buildKbTree(entries: readonly KbEntry[]): Record<KbArea, KbFolder> {
  const roots: Record<KbArea, KbFolder> = {
    wiki: { path: "wiki", name: "wiki", folders: [], files: [] },
    raw: { path: "raw", name: "raw", folders: [], files: [] },
    other: { path: "", name: "", folders: [], files: [] },
  };
  for (const e of entries) {
    const root = roots[e.area];
    const segs = e.path.split("/");
    const dirs = segs.slice(root.path ? 1 : 0, -1);
    let node = root;
    for (const d of dirs) {
      let next = node.folders.find((f) => f.name === d);
      if (!next) {
        next = { path: node.path ? `${node.path}/${d}` : d, name: d, folders: [], files: [] };
        node.folders.push(next);
      }
      node = next;
    }
    node.files.push(e);
  }
  const sort = (f: KbFolder) => {
    f.folders.sort((a, b) => byName.compare(a.name, b.name));
    // index.md 放最前，其余按文件名
    f.files.sort((a, b) => {
      const ai = /(^|\/)index\.md$/i.test(a.path) ? 0 : 1;
      const bi = /(^|\/)index\.md$/i.test(b.path) ? 0 : 1;
      return ai - bi || byName.compare(a.path, b.path);
    });
    f.folders.forEach(sort);
  };
  AREA_ORDER.forEach((a) => sort(roots[a]));
  return roots;
}

/** 某个文件的所有上级文件夹路径（用来自动展开） */
export function ancestorFolders(path: string): string[] {
  const segs = path.split("/").slice(0, -1);
  return segs.map((_, i) => segs.slice(0, i + 1).join("/"));
}

/** /kb 首页默认打开的文件 */
export function defaultKbPath(entries: readonly KbEntry[]): string | null {
  return (
    entries.find((e) => e.path === "wiki/index.md")?.path ??
    entries.find((e) => e.path.toLowerCase() === "index.md")?.path ??
    null
  );
}

// ---------- 搜索片段 ----------

export interface SnippetPart {
  text: string;
  hit: boolean;
}

/** 服务器返回的片段里命中词用 [[[ ]]] 包住 */
export function splitSnippet(snippet: string): SnippetPart[] {
  const out: SnippetPart[] = [];
  const re = /\[\[\[([\s\S]*?)\]\]\]/g;
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    if (m.index! > last) out.push({ text: snippet.slice(last, m.index), hit: false });
    if (m[1]) out.push({ text: m[1], hit: true });
    last = m.index! + m[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), hit: false });
  return out;
}
