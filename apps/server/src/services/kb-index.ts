// 知识库全文索引：SQLite FTS5 trigram（中文不分词也能搜，3 个字以上）；1–2 个字回落到 LIKE。
// 索引是派生数据，表不进 drizzle 迁移，启动时全量重建。
import type { Database } from "bun:sqlite";

export interface IndexDoc {
  path: string;
  title: string;
  body: string;
}

export interface IndexHit {
  path: string;
  snippet: string;
}

const OPEN = "[[[";
const CLOSE = "]]]";
/** 单个文件最多索引这么多字符，防止超大文件拖慢索引 */
const MAX_BODY = 1_000_000;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export class KbIndex {
  constructor(private sqlite: Database) {
    sqlite.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(path UNINDEXED, title, body, tokenize='trigram')",
    );
  }

  rebuild(docs: Iterable<IndexDoc>) {
    const insert = this.sqlite.prepare("INSERT INTO kb_fts (path, title, body) VALUES (?, ?, ?)");
    this.sqlite.transaction(() => {
      this.sqlite.exec("DELETE FROM kb_fts");
      for (const d of docs) insert.run(d.path, d.title, d.body.slice(0, MAX_BODY));
    })();
  }

  /** 按变更的路径增量更新；docs 里没有的路径视为已删除 */
  update(paths: readonly string[], docs: ReadonlyMap<string, IndexDoc>) {
    const del = this.sqlite.prepare("DELETE FROM kb_fts WHERE path = ?");
    const insert = this.sqlite.prepare("INSERT INTO kb_fts (path, title, body) VALUES (?, ?, ?)");
    this.sqlite.transaction(() => {
      for (const p of paths) {
        del.run(p);
        const d = docs.get(p);
        if (d) insert.run(d.path, d.title, d.body.slice(0, MAX_BODY));
      }
    })();
  }

  search(q: string, limit: number): IndexHit[] {
    const term = q.trim();
    if (!term) return [];
    if ([...term].length >= 3) {
      // 整个查询当作一个短语，用户输入里的引号、AND、* 等都按字面匹配
      const phrase = `"${term.replace(/"/g, '""')}"`;
      try {
        const rows = this.sqlite
          .query<{ path: string; snippet: string }, [string, number]>(
            `SELECT path, snippet(kb_fts, -1, '${OPEN}', '${CLOSE}', '…', 24) AS snippet
             FROM kb_fts WHERE kb_fts MATCH ? ORDER BY rank LIMIT ?`,
          )
          .all(phrase, limit);
        return rows.map((r) => ({ path: r.path, snippet: squash(r.snippet) }));
      } catch {
        return [];
      }
    }
    const pattern = `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = this.sqlite
      .query<{ path: string; title: string; body: string }, [string, string, string, number]>(
        `SELECT path, title, body FROM kb_fts
         WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
         ORDER BY (title LIKE ? ESCAPE '\\') DESC, path LIMIT ?`,
      )
      .all(pattern, pattern, pattern, limit);
    return rows.map((r) => ({ path: r.path, snippet: likeSnippet(r.title, r.body, term) }));
  }
}

/** LIKE 回落时自己截片段：命中处前后各 30 个字 */
export function likeSnippet(title: string, body: string, term: string): string {
  const needle = term.toLowerCase();
  for (const text of [body, title]) {
    const i = text.toLowerCase().indexOf(needle);
    if (i < 0) continue;
    const start = Math.max(0, i - 30);
    const end = Math.min(text.length, i + term.length + 30);
    return squash(
      (start > 0 ? "…" : "") +
        text.slice(start, i) +
        OPEN +
        text.slice(i, i + term.length) +
        CLOSE +
        text.slice(i + term.length, end) +
        (end < text.length ? "…" : ""),
    );
  }
  return squash(body.slice(0, 60));
}
