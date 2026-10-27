// 知识库服务：vault（git 仓库 life_vault）的服务器克隆。读、搜、写、提交、推送。
// 所有写操作和 pull 走同一把进程内互斥锁；读不加锁。接口见 kb-types.ts。
import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  kbAreaOf,
  parseWikilinks,
  resolveWikilink,
  type KbEntry,
  type KbFile,
  type KbLink,
  type KbSearchHit,
  type KbTree,
} from "@life/shared";
import { parseDoc, titleOf, typeOf } from "./kb-doc.ts";
import { Git, GitError } from "./kb-git.ts";
import { KbIndex, type IndexDoc } from "./kb-index.ts";
import { checkMoveRule, checkWriteRule, isHiddenPath, KbError, resolveKbPath } from "./kb-paths.ts";
import type { KbService, KbWriter } from "./kb-types.ts";

export { KbError } from "./kb-paths.ts";

export interface KbServiceOptions {
  /** vault 目录（服务器克隆） */
  dir: string;
  /** git 远端；null 时只用本地仓库，不 pull/push */
  remote: string | null;
  /** 推送用的 ssh 私钥（deploy key） */
  sshKey?: string | null;
  /** 放全文索引 kb_fts 的 SQLite（openDatabase 返回的 sqlite） */
  sqlite: Database;
  now?: () => Date;
  /** 测试用：git 超时 */
  gitTimeoutMs?: number;
}

export interface KbServiceImpl extends KbService {
  /** clone / init / 首次 pull / 全量建索引。不抛错，失败记在 syncError，之后 sync() 会再试 */
  init(): Promise<void>;
}

const PUSH_TRIES = 3;
const MAX_MD_BYTES = 5 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
};

export function contentTypeOf(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** 简单的异步互斥锁：sync 和 transaction 排队执行 */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(fn, fn);
    this.tail = p.catch(() => {});
    return p;
  }
}

interface FileMeta {
  mtimeMs: number;
  size: number;
  title: string;
  type: string | null;
  /** 正文里的 [[链接]] 目标（去重） */
  links: string[];
}

interface Snapshot {
  entries: KbEntry[];
  byPath: Map<string, KbEntry>;
  /** 所有文件的 (路径, mtime, size)，用来判断链接图缓存是否失效 */
  signature: string;
}

interface LinkGraph {
  signature: string;
  out: Map<string, KbLink[]>;
  back: Map<string, string[]>;
}

const isMd = (p: string) => /\.md$/i.test(p);

export function createKbService(opts: KbServiceOptions): KbServiceImpl {
  const now = opts.now ?? (() => new Date());
  const git = new Git(opts.dir, { sshKey: opts.sshKey, timeoutMs: opts.gitTimeoutMs });
  const index = new KbIndex(opts.sqlite);
  const lock = new Mutex();

  let root: string | null = null;
  let lastSyncAt: string | null = null;
  let syncError: string | null = null;
  let branch = "main";

  const meta = new Map<string, FileMeta>();
  let times: { head: string | null; map: Map<string, string> } | null = null;
  let graph: LinkGraph | null = null;

  const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

  // ---------- 初始化 ----------

  async function initLocked() {
    if (root) return;
    try {
      const dir = opts.dir;
      const hasGit = existsSync(join(dir, ".git"));
      if (!hasGit) {
        const empty = !existsSync(dir) || readdirSync(dir).length === 0;
        if (opts.remote && empty) {
          mkdirSync(dirname(dir), { recursive: true });
          await git.ok(["clone", "--", opts.remote, dir], { cwd: dirname(dir) });
        } else if (opts.remote) {
          throw new Error(`${dir} 已存在且不是 git 仓库，不能克隆 ${opts.remote}`);
        } else {
          mkdirSync(dir, { recursive: true });
          await git.ok(["init", "-q", "-b", "main"]);
        }
      }
      // 上次进程在 rebase 中途退出：放弃那次 rebase，回到原来的提交
      if (existsSync(join(dir, ".git/rebase-merge")) || existsSync(join(dir, ".git/rebase-apply"))) {
        await git.run(["rebase", "--abort"]);
      }
      branch = (await git.branch()) ?? "main";
      if (opts.remote) {
        const cur = await git.run(["remote", "get-url", "origin"]);
        if (cur.code !== 0) await git.ok(["remote", "add", "origin", opts.remote]);
        else if (cur.stdout.trim() !== opts.remote) {
          console.warn(`[kb] ${dir} 的 origin 是 ${cur.stdout.trim()}，和 VAULT_REMOTE 不一致，沿用现有 origin`);
        }
      }
      root = realpathSync(dir);
      syncError = null;
      if (opts.remote) await pullLocked();
      else lastSyncAt = now().toISOString();
    } catch (err) {
      syncError = `知识库初始化失败：${errMsg(err)}`;
      console.error("[kb]", syncError);
    }
    if (root) rebuildIndex();
  }

  // ---------- git 同步 ----------

  const remoteRef = () => `refs/remotes/origin/${branch}`;

  async function remoteHasBranch() {
    return (await git.run(["rev-parse", "--verify", "-q", remoteRef()])).code === 0;
  }

  /** fetch + rebase 到远端。冲突时放弃 rebase 并抛错（不自动解决） */
  async function fetchRebase() {
    await git.ok(["fetch", "--quiet", "origin"]);
    if (!(await remoteHasBranch())) return;
    const head = await git.head();
    if (!head) {
      // 本地还没有提交（空仓库刚建好）：直接对齐远端
      await git.ok(["reset", "--hard", "-q", remoteRef()]);
      return;
    }
    const r = await git.run(["rebase", "--quiet", remoteRef()]);
    if (r.code !== 0) {
      await git.run(["rebase", "--abort"]);
      throw new Error(`和远端冲突，服务器不自动解决，请在电脑上处理后再推送：${(r.stderr || r.stdout).trim().split("\n")[0]}`);
    }
  }

  /** 本地有没推出去的提交 */
  async function ahead(): Promise<boolean> {
    if (!(await git.head())) return false;
    if (!(await remoteHasBranch())) return true;
    const out = await git.ok(["rev-list", "--count", `${remoteRef()}..HEAD`]);
    return Number(out.trim()) > 0;
  }

  /** push，被拒就 fetch + rebase 再推，最多 PUSH_TRIES 次。失败抛最后一次的错 */
  async function pushWithRetry() {
    let last: unknown = null;
    for (let i = 0; i < PUSH_TRIES; i++) {
      if (i > 0) await fetchRebase();
      const r = await git.run(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);
      if (r.code === 0) return;
      last = new GitError(["push"], r.code, r.stderr || r.stdout);
    }
    throw last;
  }

  /** pull --rebase，并把之前没推出去的提交补推 */
  async function pullLocked() {
    if (!opts.remote) {
      lastSyncAt = now().toISOString();
      return;
    }
    try {
      await fetchRebase();
      if (await ahead()) await pushWithRetry();
      lastSyncAt = now().toISOString();
      syncError = null;
    } catch (err) {
      syncError = errMsg(err);
    }
  }

  // ---------- 读：目录树、元数据、链接图 ----------

  function walk(dir: string, prefix: string, out: Array<{ rel: string; mtimeMs: number; size: number }>) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      let st;
      try {
        st = lstatSync(join(dir, name));
      } catch {
        continue;
      }
      // 不跟随符号链接，防止目录树带出 vault 外的文件
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(join(dir, name), rel, out);
      else if (st.isFile()) out.push({ rel, mtimeMs: st.mtimeMs, size: st.size });
    }
  }

  function metaOf(rel: string, abs: string, mtimeMs: number, size: number): FileMeta {
    const cached = meta.get(rel);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached;
    let m: FileMeta;
    if (isMd(rel) && size <= MAX_MD_BYTES) {
      let text = "";
      try {
        text = readFileSync(abs, "utf8");
      } catch {}
      const doc = parseDoc(text);
      m = { mtimeMs, size, title: titleOf(rel, doc), type: typeOf(doc), links: [...new Set(parseWikilinks(doc.body).map((l) => l.target))] };
    } else {
      m = { mtimeMs, size, title: titleOf(rel, null), type: null, links: [] };
    }
    meta.set(rel, m);
    return m;
  }

  async function commitTimes(): Promise<Map<string, string>> {
    const head = await git.head().catch(() => null);
    if (times && times.head === head) return times.map;
    let map = new Map<string, string>();
    if (head) {
      try {
        map = await git.lastCommitTimes();
      } catch (err) {
        console.error("[kb] git log 失败", errMsg(err));
      }
    }
    times = { head, map };
    return map;
  }

  async function snapshot(): Promise<Snapshot> {
    if (!root) return { entries: [], byPath: new Map(), signature: "" };
    const files: Array<{ rel: string; mtimeMs: number; size: number }> = [];
    walk(root, "", files);
    files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const ct = await commitTimes();
    const seen = new Set<string>();
    const entries: KbEntry[] = [];
    const sig: string[] = [];
    for (const f of files) {
      seen.add(f.rel);
      const m = metaOf(f.rel, join(root, f.rel), f.mtimeMs, f.size);
      sig.push(`${f.rel}\0${f.mtimeMs}\0${f.size}`);
      entries.push({
        path: f.rel,
        title: m.title,
        area: kbAreaOf(f.rel),
        type: m.type,
        updatedAt: ct.get(f.rel) ?? new Date(f.mtimeMs).toISOString(),
        size: f.size,
        isAsset: !isMd(f.rel),
      });
    }
    for (const k of meta.keys()) if (!seen.has(k)) meta.delete(k);
    return { entries, byPath: new Map(entries.map((e) => [e.path, e])), signature: Bun.hash(sig.join("\n")).toString(36) };
  }

  function linkGraph(snap: Snapshot): LinkGraph {
    if (graph && graph.signature === snap.signature) return graph;
    const paths = snap.entries.map((e) => e.path);
    const resolved = new Map<string, string | null>();
    const resolve = (t: string) => {
      if (!resolved.has(t)) resolved.set(t, resolveWikilink(t, paths));
      return resolved.get(t)!;
    };
    const out = new Map<string, KbLink[]>();
    const back = new Map<string, string[]>();
    for (const e of snap.entries) {
      const links = meta.get(e.path)?.links ?? [];
      if (!links.length) continue;
      const list = links.map((target) => ({ target, path: resolve(target) }));
      out.set(e.path, list);
      for (const p of new Set(list.map((l) => l.path))) {
        if (!p || p === e.path) continue;
        const arr = back.get(p) ?? [];
        arr.push(e.path);
        back.set(p, arr);
      }
    }
    graph = { signature: snap.signature, out, back };
    return graph;
  }

  // ---------- 索引 ----------

  function indexDocOf(rel: string): IndexDoc | null {
    if (!root || !isMd(rel) || isHiddenPath(rel)) return null;
    const abs = join(root, rel);
    try {
      const st = lstatSync(abs);
      if (!st.isFile() || st.size > MAX_MD_BYTES) return null;
      const doc = parseDoc(readFileSync(abs, "utf8"));
      return { path: rel, title: titleOf(rel, doc), body: doc.body };
    } catch {
      return null;
    }
  }

  function rebuildIndex() {
    if (!root) return;
    const files: Array<{ rel: string; mtimeMs: number; size: number }> = [];
    walk(root, "", files);
    const docs: IndexDoc[] = [];
    for (const f of files) {
      const d = indexDocOf(f.rel);
      if (d) docs.push(d);
    }
    index.rebuild(docs);
  }

  /** HEAD 从 before 变到 after 后更新索引 */
  async function refreshIndex(before: string | null, after: string | null) {
    if (before === after) return;
    if (!before || !after) return rebuildIndex();
    let changed: string[];
    try {
      changed = await git.changedBetween(before, after);
    } catch {
      return rebuildIndex();
    }
    const docs = new Map<string, IndexDoc>();
    for (const p of changed) {
      const d = indexDocOf(p);
      if (d) docs.set(p, d);
    }
    index.update(changed, docs);
  }

  // ---------- 写事务 ----------

  class Writer implements KbWriter {
    /** 第一次碰到某个路径时的原始内容，null 表示原来不存在；失败时按它还原 */
    backups = new Map<string, Uint8Array | null>();
    /** 本次要暂存的路径（含移动的源） */
    staged = new Set<string>();
    private order: string[] = [];
    constructor(private root: string) {}

    get touched(): readonly string[] {
      return [...this.order];
    }

    private async backup(rel: string, abs: string) {
      if (this.backups.has(rel)) return;
      try {
        this.backups.set(rel, new Uint8Array(await readFile(abs)));
      } catch {
        this.backups.set(rel, null);
      }
    }

    private touch(rel: string) {
      this.staged.add(rel);
      if (!this.order.includes(rel)) this.order.push(rel);
    }

    async write(path: string, content: string | Uint8Array) {
      const { rel, abs } = resolveKbPath(this.root, path, { strict: true });
      let exists = false;
      try {
        const st = lstatSync(abs);
        if (!st.isFile()) throw new KbError(409, `${rel} 不是普通文件`);
        exists = true;
      } catch (err) {
        if (err instanceof KbError) throw err;
      }
      checkWriteRule(rel, exists ? "overwrite" : "create");
      await this.backup(rel, abs);
      try {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
      } catch (err) {
        throw new KbError(409, `写入 ${rel} 失败：${errMsg(err)}`);
      }
      this.touch(rel);
    }

    async move(from: string, to: string) {
      const src = resolveKbPath(this.root, from, { strict: true });
      const dst = resolveKbPath(this.root, to, { strict: true });
      checkMoveRule(src.rel, dst.rel);
      let st;
      try {
        st = lstatSync(src.abs);
      } catch {
        throw new KbError(404, `${src.rel} 不存在`);
      }
      if (!st.isFile()) throw new KbError(409, `${src.rel} 不是普通文件`);
      if (existsSync(dst.abs)) throw new KbError(409, `${dst.rel} 已存在`);
      await this.backup(src.rel, src.abs);
      await this.backup(dst.rel, dst.abs);
      try {
        await mkdir(dirname(dst.abs), { recursive: true });
        await rename(src.abs, dst.abs);
      } catch (err) {
        throw new KbError(409, `移动 ${src.rel} 失败：${errMsg(err)}`);
      }
      this.staged.add(src.rel);
      this.order = this.order.filter((p) => p !== src.rel);
      this.touch(dst.rel);
    }

    /** 还原本次碰过的文件：新建的删掉，改过的写回原内容 */
    async revert() {
      for (const [rel, bytes] of this.backups) {
        const abs = join(this.root, rel);
        try {
          if (bytes === null) await rm(abs, { force: true });
          else {
            await mkdir(dirname(abs), { recursive: true });
            await writeFile(abs, bytes);
          }
        } catch (err) {
          console.error(`[kb] 还原 ${rel} 失败`, errMsg(err));
        }
      }
    }
  }

  /** 暂存并提交；没有改动返回 null */
  async function commitTouched(w: Writer, message: string): Promise<string | null> {
    if (!w.staged.size || !root) return null;
    const present: string[] = [];
    const gone: string[] = [];
    for (const p of w.staged) (existsSync(join(root, p)) ? present : gone).push(p);
    if (present.length) await git.ok(["add", "-f", "--", ...present]);
    if (gone.length) await git.ok(["rm", "-q", "--cached", "--ignore-unmatch", "--", ...gone]);
    const diff = await git.run(["diff", "--cached", "--quiet", "--", ...w.staged]);
    if (diff.code === 0) return null;
    // 不带路径：同一事务里新建又移走的文件不在 HEAD 里，带路径会报 pathspec 不匹配。
    // 暂存区里只有本次的改动（失败时会 unstage）。
    await git.ok(["commit", "-q", "-m", message]);
    return git.head();
  }

  async function unstage(w: Writer) {
    if (!w.staged.size) return;
    const head = await git.head();
    if (head) await git.run(["reset", "-q", "HEAD", "--", ...w.staged]);
    else await git.run(["rm", "-q", "-r", "--cached", "--ignore-unmatch", "--", ...w.staged]);
  }

  async function requireRoot(): Promise<string> {
    await initLocked();
    if (!root) throw new KbError(409, syncError ?? "知识库未就绪");
    return root;
  }

  // ---------- 对外接口 ----------

  async function tree(): Promise<KbTree> {
    const snap = await snapshot();
    return { entries: snap.entries, head: root ? await git.head().catch(() => null) : null, lastSyncAt, syncError };
  }

  return {
    init: () => lock.run(initLocked),

    tree,

    async file(path) {
      if (!isMd(path)) throw new KbError(400, "只能读取 .md 文件");
      if (!root) return null;
      resolveKbPath(root, path);
      const snap = await snapshot();
      const entry = snap.byPath.get(path);
      if (!entry) return null;
      let text: string;
      try {
        text = await readFile(join(root, path), "utf8");
      } catch {
        return null;
      }
      const doc = parseDoc(text);
      const g = linkGraph(snap);
      const backlinks = (g.back.get(path) ?? []).map((p) => snap.byPath.get(p)).filter((e): e is KbEntry => !!e);
      const file: KbFile = { entry, frontmatter: doc.frontmatter, body: doc.body, outLinks: g.out.get(path) ?? [], backlinks };
      return file;
    },

    async asset(path) {
      if (!root) return null;
      const { abs } = resolveKbPath(root, path);
      try {
        const st = lstatSync(abs);
        if (!st.isFile()) return null;
      } catch {
        return null;
      }
      return { bytes: new Uint8Array(await readFile(abs)), contentType: contentTypeOf(path) };
    },

    async search(q, limit = 20) {
      if (!root) return [];
      const snap = await snapshot();
      const hits: KbSearchHit[] = [];
      for (const h of index.search(q, Math.min(Math.max(limit, 1), 100) * 2)) {
        const entry = snap.byPath.get(h.path);
        if (entry) hits.push({ entry, snippet: h.snippet });
        if (hits.length >= limit) break;
      }
      return hits;
    },

    async sync() {
      await lock.run(async () => {
        if (!root) return initLocked();
        const before = await git.head();
        await pullLocked();
        const after = await git.head();
        // 只用本地仓库时没有 diff 可依据（文件可能被手工改过），直接全量重建
        if (!opts.remote) rebuildIndex();
        else await refreshIndex(before, after);
      });
      return tree();
    },

    transaction(message, fn) {
      return lock.run(async () => {
        const dir = await requireRoot();
        const before = await git.head();
        if (opts.remote) {
          try {
            await fetchRebase();
          } catch (err) {
            // 拉不下来也先写本地，下次同步再推
            syncError = errMsg(err);
          }
        }
        const w = new Writer(dir);
        let commit: string | null;
        try {
          await fn(w);
          commit = await commitTouched(w, message);
        } catch (err) {
          await unstage(w).catch(() => {});
          await w.revert();
          // 前面 pull 下来的改动照样要进索引
          await refreshIndex(before, await git.head()).catch(() => {});
          throw err;
        }
        if (commit && opts.remote) {
          try {
            await pushWithRetry();
            lastSyncAt = now().toISOString();
            syncError = null;
          } catch (err) {
            syncError = `推送失败，提交保留在服务器本地，下次同步再推：${errMsg(err)}`;
          }
          // rebase 之后提交 hash 会变
          commit = await git.head();
        }
        await refreshIndex(before, await git.head());
        return { commit, touched: [...w.touched] };
      });
    },
  };
}
