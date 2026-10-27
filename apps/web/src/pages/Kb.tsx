// 知识库：目录树（wiki → raw → 其他）、markdown 正文和 [[双链]]、反链、全文搜索、立即同步。
// URL 就是 vault 相对路径：/kb/wiki/concepts/三层能力.md。手机宽度下目录树收进抽屉。
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import type { KbArea, KbEntry, KbFile, KbTree } from "@life/shared";
import { ApiError, api, errorText } from "../api.ts";
import { KbMarkdown } from "../components/KbMarkdown.tsx";
import { Badge, Button, Card, Empty, ErrorText, Loading, inputCls } from "../components/ui.tsx";
import { fmtDateTime } from "../lib/format.ts";
import {
  AREA_LABELS,
  AREA_ORDER,
  ancestorFolders,
  buildKbTree,
  defaultKbPath,
  isImagePath,
  isMarkdownPath,
  kbAssetHref,
  kbHref,
  splitSnippet,
  type KbFolder,
} from "../lib/kb.ts";
import { isUnavailable, keys, useKbFile, useKbSearch, useKbTree } from "../lib/queries.ts";

export function KbPage() {
  const params = useParams();
  // react-router 已按段解码
  const path = (params["*"] ?? "").replace(/^\/+|\/+$/g, "");
  const tree = useKbTree();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(t);
  }, [input]);

  const closeDrawer = useCallback(() => setDrawer(false), []);
  // 换页面时收起抽屉
  useEffect(() => {
    setDrawer(false);
  }, [location.pathname]);

  if (tree.isPending) return <Loading />;
  if (tree.isError) {
    return isUnavailable(tree.error) ? <KbUnavailable error={tree.error} /> : <ErrorText error={tree.error} />;
  }

  const entries = tree.data.entries;
  if (!path) {
    const def = defaultKbPath(entries);
    if (def) return <Navigate to={kbHref(def)} replace />;
  }

  const clearSearch = () => {
    setInput("");
    setQ("");
  };
  const treeNav = (
    <KbTreeNav
      entries={entries}
      current={path}
      toggled={toggled}
      onToggle={(key, open) => setToggled((t) => ({ ...t, [key]: open }))}
    />
  );

  return (
    <div className="md:grid md:grid-cols-[15rem_minmax(0,1fr)] md:gap-6">
      <aside className="hidden md:block">
        <nav
          aria-label="知识库目录"
          className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-700 dark:bg-slate-900"
        >
          {treeNav}
        </nav>
      </aside>

      <div className="min-w-0">
        <div className="mb-2 flex items-center gap-2">
          <Button
            id="kb-drawer-toggle"
            className="shrink-0 md:hidden"
            aria-expanded={drawer}
            aria-controls="kb-drawer"
            onClick={() => setDrawer(true)}
          >
            <span aria-hidden="true">☰</span> 目录
          </Button>
          <form role="search" className="min-w-0 flex-1" onSubmit={(e) => e.preventDefault()}>
            <label>
              <span className="sr-only">搜索知识库</span>
              <input
                type="search"
                className={inputCls}
                value={input}
                placeholder="搜索知识库"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") clearSearch();
                }}
              />
            </label>
          </form>
        </div>
        <SyncBar tree={tree.data} />

        {q ? (
          <KbSearchResults q={q} onPick={clearSearch} />
        ) : !path ? (
          <>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">知识库</h1>
            <div className="mt-4">
              <Empty>{entries.length ? "从目录里选一个页面开始阅读" : "知识库还是空的。去「投喂」丢点东西进来"}</Empty>
            </div>
          </>
        ) : (
          <KbFileView path={path} entries={entries} />
        )}
      </div>

      {drawer && <KbDrawer onClose={closeDrawer}>{treeNav}</KbDrawer>}
    </div>
  );
}

// ---------- 未配置 ----------

export function KbUnavailable({ error }: { error: unknown }) {
  const notImplemented = error instanceof ApiError && error.status === 501;
  return (
    <Card testId="kb-unavailable">
      <h2 className="text-lg font-semibold">知识库未配置</h2>
      <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
        {notImplemented
          ? "服务器这个版本还没有知识库功能，更新服务器后再来。"
          : "服务器上还没有接好知识库仓库。在服务器的 .env 里设置 VAULT_DIR（需要同步 GitHub 时再加 VAULT_REMOTE），重启服务后再来。"}
      </p>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">服务器返回：{errorText(error)}</p>
    </Card>
  );
}

// ---------- 同步 ----------

function SyncBar({ tree }: { tree: KbTree }) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState("");
  const sync = useMutation({
    mutationFn: api.kbSync,
    onMutate: () => setMsg(""),
    onSuccess: async (t) => {
      qc.setQueryData(keys.kbTree, t);
      setMsg(t.syncError ? "同步失败" : "已同步到最新");
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.kbFile() }),
        qc.invalidateQueries({ queryKey: ["kb", "search"] }),
      ]);
    },
  });

  return (
    <div className="mb-4" data-testid="kb-sync">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
        <span>
          {tree.head ? (
            <>
              版本 <code className="font-mono">{tree.head.slice(0, 7)}</code>
            </>
          ) : (
            "仓库未初始化"
          )}
        </span>
        <span aria-hidden="true">·</span>
        <span>{tree.lastSyncAt ? `上次同步 ${fmtDateTime(tree.lastSyncAt)}` : "还没同步过"}</span>
        <Button size="sm" variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate()}>
          <span aria-hidden="true">↻</span> {sync.isPending ? "同步中…" : "同步"}
        </Button>
        <Link to="/inbox" className="ml-auto text-indigo-700 underline dark:text-indigo-300">
          投喂
        </Link>
      </div>
      {tree.syncError && (
        <p className="mt-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-100">
          <span aria-hidden="true">⚠ </span>最近一次同步失败：{tree.syncError}
        </p>
      )}
      <ErrorText error={sync.error} />
      <p role="status" aria-live="polite" className="sr-only">
        {msg}
      </p>
    </div>
  );
}

// ---------- 目录树 ----------

function countFiles(f: KbFolder): number {
  return f.files.length + f.folders.reduce((n, c) => n + countFiles(c), 0);
}

function KbTreeNav({
  entries,
  current,
  toggled,
  onToggle,
}: {
  entries: KbEntry[];
  current: string;
  toggled: Record<string, boolean>;
  onToggle: (key: string, open: boolean) => void;
}) {
  const roots = useMemo(() => buildKbTree(entries), [entries]);
  const ancestors = useMemo(() => new Set(ancestorFolders(current)), [current]);
  const currentArea: KbArea | null = entries.find((e) => e.path === current)?.area ?? null;
  const isOpen = (key: string, def: boolean) => toggled[key] ?? def;

  if (!entries.length) return <p className="p-2 text-sm text-slate-600 dark:text-slate-400">还没有文件</p>;

  const renderFolder = (folder: KbFolder, depth: number): ReactNode => (
    <ul className="ml-3 border-l border-slate-200 pl-1 dark:border-slate-700" data-depth={depth}>
      {folder.folders.map((sub) => {
        const open = isOpen(sub.path, ancestors.has(sub.path));
        return (
          <li key={sub.path}>
            <FolderButton label={sub.name} count={countFiles(sub)} open={open} onClick={() => onToggle(sub.path, !open)} />
            {open && renderFolder(sub, depth + 1)}
          </li>
        );
      })}
      {folder.files.map((e) => (
        <li key={e.path}>
          <Link
            to={kbHref(e.path)}
            aria-current={e.path === current ? "page" : undefined}
            title={e.path}
            className={`flex min-h-9 items-center gap-1 rounded-md px-2 py-1 text-sm ${
              e.path === current
                ? "bg-indigo-50 font-medium text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            }`}
          >
            <span className="truncate">{e.title}</span>
            {e.isAsset && (
              <span className="ml-auto shrink-0 text-xs text-slate-500 dark:text-slate-400">附件</span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <ul className="space-y-1">
      {AREA_ORDER.map((area) => {
        const root = roots[area];
        const n = countFiles(root);
        if (!n) return null;
        const key = `area:${area}`;
        const open = isOpen(key, area === "wiki" || currentArea === area);
        return (
          <li key={area}>
            <FolderButton label={AREA_LABELS[area]} count={n} open={open} strong onClick={() => onToggle(key, !open)} />
            {open && renderFolder(root, 0)}
          </li>
        );
      })}
    </ul>
  );
}

function FolderButton({
  label,
  count,
  open,
  strong,
  onClick,
}: {
  label: string;
  count: number;
  open: boolean;
  strong?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onClick}
      className={`flex min-h-9 w-full items-center gap-1 rounded-md px-2 py-1 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${
        strong ? "font-semibold text-slate-900 dark:text-slate-100" : "font-medium text-slate-800 dark:text-slate-200"
      }`}
    >
      <span aria-hidden="true" className="w-3 shrink-0 text-xs text-slate-500">
        {open ? "▾" : "▸"}
      </span>
      <span className="truncate">{label}</span>
      <span className="ml-auto shrink-0 text-xs font-normal text-slate-500 dark:text-slate-400">
        <span className="sr-only">，</span>
        {count}
        <span className="sr-only"> 个文件</span>
      </span>
    </button>
  );
}

function KbDrawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const dialog = document.getElementById("kb-drawer");
    document.getElementById("kb-drawer-close")?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      // 关闭（Esc、✕、点遮罩）时焦点回到「目录」按钮；点链接跳走时 App 已把焦点移到正文，不抢
      const a = document.activeElement;
      if (!a || a === document.body || dialog?.contains(a)) {
        document.getElementById("kb-drawer-toggle")?.focus({ preventScroll: true });
      }
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <div className="absolute inset-0 bg-slate-900/40" aria-hidden="true" onClick={onClose} />
      <div
        id="kb-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kb-drawer-title"
        className="absolute inset-y-0 left-0 flex w-[85%] max-w-sm flex-col bg-white shadow-xl dark:bg-slate-900"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-slate-700">
          <h2 id="kb-drawer-title" className="font-semibold">
            目录
          </h2>
          <Button id="kb-drawer-close" variant="ghost" size="sm" aria-label="关闭目录" onClick={onClose}>
            <span aria-hidden="true">✕</span>
          </Button>
        </div>
        <nav aria-label="知识库目录" className="flex-1 overflow-y-auto p-2 pb-[max(env(safe-area-inset-bottom),0.5rem)]">
          {children}
        </nav>
      </div>
    </div>
  );
}

// ---------- 文件 ----------

/** 正文第一行是和标题相同的 # 标题时去掉，避免页面上出现两遍 */
function stripLeadingTitle(body: string, title: string): string {
  const m = body.match(/^\s*#\s+(.+?)\s*#*\s*(?:\r?\n|$)/);
  return m && m[1] === title ? body.slice(m[0].length) : body;
}

function KbFileView({ path, entries }: { path: string; entries: KbEntry[] }) {
  const paths = useMemo(() => entries.map((e) => e.path), [entries]);
  const asset = !isMarkdownPath(path);
  const file = useKbFile(asset ? null : path);
  const entry = entries.find((e) => e.path === path);
  const { hash } = useLocation();
  const loaded = !!file.data;

  // [[页面#标题]]：正文渲染后滚到对应标题（推迟一帧，排在 App 切页时的"滚到顶"之后）
  useEffect(() => {
    if (!loaded || !hash) return;
    let id: string;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch {
      return;
    }
    const raf = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(raf);
  }, [loaded, hash, path]);

  if (asset) return <KbAssetView path={path} entry={entry} />;
  if (file.isPending) return <Loading />;
  if (file.isError) {
    if (isUnavailable(file.error)) return <KbUnavailable error={file.error} />;
    if (file.error instanceof ApiError && file.error.status === 404) {
      return (
        <>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">找不到页面</h1>
          <div className="mt-4">
            <Empty>
              <code className="break-all">{path}</code> 不存在，可能已被移动或删除。试试同步，或
              <Link to="/kb" className="text-indigo-700 underline dark:text-indigo-300">
                回到首页
              </Link>
            </Empty>
          </div>
        </>
      );
    }
    return <ErrorText error={file.error} />;
  }

  const f = file.data;
  return (
    <article aria-labelledby="kb-title">
      <KbHeader entry={f.entry} frontmatter={f.frontmatter} />
      <KbMarkdown body={stripLeadingTitle(f.body, f.entry.title)} path={f.entry.path} paths={paths} />
      <Backlinks file={f} />
    </article>
  );
}

const AREA_TONES = { wiki: "indigo", raw: "slate", other: "slate" } as const;

function KbHeader({ entry, frontmatter }: { entry: KbEntry; frontmatter: Record<string, unknown> }) {
  return (
    <header className="mb-4">
      <h1 id="kb-title" className="text-2xl font-bold break-words text-slate-900 dark:text-slate-50">
        {entry.title}
      </h1>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
        <Badge tone={AREA_TONES[entry.area]}>{AREA_LABELS[entry.area]}</Badge>
        {entry.type && <Badge tone="sky">{entry.type}</Badge>}
        <span>更新于 {fmtDateTime(entry.updatedAt)}</span>
      </div>
      <FrontmatterChips fm={frontmatter} />
      <p className="mt-1 font-mono text-xs break-all text-slate-500 dark:text-slate-400">{entry.path}</p>
    </header>
  );
}

/** frontmatter 里的其余字段显示成小标签；reviewed: false 用醒目一点的颜色 */
function FrontmatterChips({ fm }: { fm: Record<string, unknown> }) {
  const items = Object.entries(fm)
    .filter(([k, v]) => k !== "title" && k !== "type" && v !== null && v !== undefined && v !== "")
    .map(([k, v]) => {
      const text = Array.isArray(v) ? v.map(String).join("、") : typeof v === "object" ? JSON.stringify(v) : String(v);
      return { k, text, long: text.length > 40 };
    });
  if (!items.length) return null;
  return (
    <ul aria-label="页面属性" className="mt-2 flex flex-wrap gap-1.5" data-testid="kb-frontmatter">
      {items.map(({ k, text, long }) => {
        const warn = k === "reviewed" && text === "false";
        return (
          <li
            key={k}
            title={warn ? "服务器 agent 写的页面，还没有人审阅" : long ? text : undefined}
            className={`inline-flex max-w-full items-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] ${
              warn
                ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-100"
                : "border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400"
            }`}
          >
            <span className="truncate">
              {k}: {long ? `${text.slice(0, 40)}…` : text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Backlinks({ file }: { file: KbFile }) {
  const n = file.backlinks.length;
  return (
    <section aria-labelledby="kb-backlinks" className="mt-8 border-t border-slate-200 pt-4 dark:border-slate-700">
      <h2 id="kb-backlinks" className="text-base font-semibold">
        反向链接（{n}）
      </h2>
      {n ? (
        <ul className="mt-2 space-y-1" data-testid="kb-backlinks">
          {file.backlinks.map((b) => (
            <li key={b.path}>
              <Link to={kbHref(b.path)} className="text-indigo-700 underline dark:text-indigo-300">
                {b.title}
              </Link>
              <span className="ml-2 font-mono text-xs break-all text-slate-500 dark:text-slate-400">{b.path}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">还没有其他页面链接到这里</p>
      )}
    </section>
  );
}

function KbAssetView({ path, entry }: { path: string; entry: KbEntry | undefined }) {
  const title = entry?.title ?? path.slice(path.lastIndexOf("/") + 1);
  return (
    <article aria-labelledby="kb-title">
      <h1 id="kb-title" className="text-2xl font-bold break-words">
        {title}
      </h1>
      <p className="mt-1 font-mono text-xs break-all text-slate-500 dark:text-slate-400">{path}</p>
      {isImagePath(path) && <img src={kbAssetHref(path)} alt={title} className="mt-4 h-auto max-w-full rounded-lg" />}
      <p className="mt-3 text-sm">
        <a href={kbAssetHref(path)} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline dark:text-indigo-300">
          在新标签页打开附件
        </a>
      </p>
    </article>
  );
}

// ---------- 搜索 ----------

function KbSearchResults({ q, onPick }: { q: string; onPick: () => void }) {
  const search = useKbSearch(q);
  const navigate = useNavigate();
  return (
    <section aria-labelledby="kb-search-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="kb-search-title" className="text-lg font-semibold break-all">
          搜索「{q}」
        </h2>
        <Button size="sm" variant="ghost" onClick={onPick}>
          清除
        </Button>
      </div>
      {search.isPending ? (
        <Loading label="搜索中…" />
      ) : search.isError ? (
        isUnavailable(search.error) ? <KbUnavailable error={search.error} /> : <ErrorText error={search.error} />
      ) : (
        <>
          <p role="status" className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {search.data.length ? `${search.data.length} 条结果` : "没有找到"}
          </p>
          <ul
            className={`mt-2 space-y-2 ${search.isPlaceholderData ? "opacity-60" : ""}`}
            aria-busy={search.isFetching}
            data-testid="kb-search-results"
          >
            {search.data.map((h) => (
              <li key={h.entry.path}>
                <Link
                  to={kbHref(h.entry.path)}
                  onClick={(e) => {
                    e.preventDefault();
                    onPick();
                    navigate(kbHref(h.entry.path));
                  }}
                  className="block rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900"
                >
                  <span className="font-medium text-indigo-800 dark:text-indigo-200">{h.entry.title}</span>
                  <span className="ml-2 font-mono text-xs break-all text-slate-500 dark:text-slate-400">{h.entry.path}</span>
                  <span className="mt-1 block text-sm text-slate-700 dark:text-slate-300">
                    {splitSnippet(h.snippet).map((p, i) =>
                      p.hit ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>,
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
