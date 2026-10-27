// 知识库正文渲染：[[双链]] 先转成普通 markdown 链接，再交给 react-markdown + remark-gfm。
// 站内链接（/kb/...）用路由跳转，不刷新页面；附件走 /api/kb/asset（同源，带 cookie）。
import { Children, isValidElement, useMemo, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Link } from "react-router";
import { wikilinksToMarkdown } from "@life/shared";
import { isMarkdownPath, kbAssetHref, kbHref, resolveRelative } from "../lib/kb.ts";

/** 标题的纯文本，用作锚点 id，让 [[页面#标题]] 能跳到位置 */
function nodeText(node: ReactNode): string {
  let out = "";
  Children.forEach(node, (c) => {
    if (typeof c === "string" || typeof c === "number") out += String(c);
    else if (isValidElement<{ children?: ReactNode }>(c)) out += nodeText(c.props.children);
  });
  return out;
}

function heading(Tag: "h1" | "h2" | "h3" | "h4") {
  return ({ node: _node, children, ...props }: { node?: unknown; children?: ReactNode }) => (
    <Tag id={nodeText(children).trim() || undefined} {...props}>
      {children}
    </Tag>
  );
}

const components: Components = {
  a: ({ node: _node, href = "", children, ...props }) => {
    if (href.startsWith("/kb/")) {
      return (
        <Link to={href} {...props}>
          {children}
        </Link>
      );
    }
    if (href.startsWith("#")) {
      return (
        <a href={href} {...props}>
          {children}
        </a>
      );
    }
    return (
      <a href={href} {...props} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
  img: ({ node: _node, alt, ...props }) => <img alt={alt ?? ""} loading="lazy" {...props} />,
  h1: heading("h1"),
  h2: heading("h2"),
  h3: heading("h3"),
  h4: heading("h4"),
};

export function KbMarkdown({ body, path, paths }: { body: string; path: string; paths: readonly string[] }) {
  const source = useMemo(() => wikilinksToMarkdown(body, paths, (p, h) => kbHref(p, h), kbAssetHref), [body, paths]);
  const pathSet = useMemo(() => new Set(paths), [paths]);

  // 普通 markdown 的相对链接按当前文件目录解析；wikilink 生成的 /kb/、/api/kb/asset 已是站内绝对路径，
  // 交给默认规则（只放行 http、https、mailto 等安全协议和相对路径）
  const urlTransform = (url: string, key: string) => {
    const resolved = resolveRelative(path, url);
    if (!resolved) return defaultUrlTransform(url);
    if (key === "src") return kbAssetHref(resolved);
    if (isMarkdownPath(resolved)) return kbHref(resolved);
    if (pathSet.has(`${resolved}.md`)) return kbHref(`${resolved}.md`);
    return kbAssetHref(resolved);
  };

  return (
    <div className="md md-kb">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={urlTransform}>
        {source}
      </ReactMarkdown>
    </div>
  );
}
