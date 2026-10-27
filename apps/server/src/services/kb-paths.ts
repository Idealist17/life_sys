// 知识库的路径安全。所有读写都先经过 resolveKbPath，权限规则见 kb-types.ts 的 KbWriter。
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { HttpError } from "../http.ts";

export class KbError extends HttpError {
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(status, message);
  }
}

export interface SafePath {
  /** vault 相对路径（/ 分隔） */
  rel: string;
  /** 绝对路径 */
  abs: string;
}

const MAX_PATH = 500;

/** 只做字面检查：相对路径、无 ..、无反斜杠、无 NUL、不碰 .git */
export function checkRelPath(input: string): string {
  if (typeof input !== "string" || !input || input.length > MAX_PATH) throw new KbError(400, "路径不合法");
  if (input.includes("\0") || input.includes("\\")) throw new KbError(400, "路径不合法");
  if (input.startsWith("/") || /^[A-Za-z]:/.test(input)) throw new KbError(400, "路径必须是 vault 相对路径");
  for (const seg of input.split("/")) {
    if (!seg || seg === "." || seg === "..") throw new KbError(400, "路径不合法");
    // 大小写不敏感的文件系统上 .GIT 也是 .git
    if (seg.toLowerCase() === ".git") throw new KbError(403, "不能访问 .git");
    // .obsidian、.trash 等点文件不在目录树里，也不让读写
    if (seg.startsWith(".")) throw new KbError(403, "不能访问隐藏文件");
  }
  return input;
}

/** 最深的已存在前缀 */
function deepestExisting(abs: string, root: string): string {
  let p = abs;
  while (p !== root && p.startsWith(root)) {
    try {
      lstatSync(p);
      return p;
    } catch {
      p = dirname(p);
    }
  }
  return root;
}

const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);

/**
 * 校验并解析 vault 相对路径。root 必须是 realpath 过的。
 * 读：真实路径（跟随符号链接后）必须仍在 root 内。
 * 写（strict）：路径上不允许任何符号链接，真实路径必须和字面路径完全一致，
 * 防止 wiki/ 下的链接把写操作带进 raw/ 或 vault 外面。
 */
export function resolveKbPath(root: string, input: string, opts: { strict?: boolean } = {}): SafePath {
  const rel = checkRelPath(input);
  const abs = join(root, rel);
  if (!inside(abs, root)) throw new KbError(400, "路径不合法");
  const existing = deepestExisting(abs, root);
  let real: string;
  try {
    real = realpathSync(existing);
  } catch {
    // 悬空的符号链接
    throw new KbError(403, "路径指向 vault 之外");
  }
  if (!inside(real, root)) throw new KbError(403, "路径指向 vault 之外");
  if (opts.strict && real !== existing) throw new KbError(403, "不能通过符号链接写入");
  return { rel, abs };
}

export type WriteKind = "create" | "overwrite";

/** wiki/ 新建和覆盖；raw/ 只能新建；其他目录拒绝 */
export function checkWriteRule(rel: string, kind: WriteKind) {
  if (rel.startsWith("wiki/")) return;
  if (rel.startsWith("raw/")) {
    if (kind === "overwrite") throw new KbError(409, `raw/ 只能新建，不能覆盖：${rel}`);
    return;
  }
  throw new KbError(403, `服务器只能写 wiki/ 和 raw/：${rel}`);
}

/** 只允许 raw/inbox/ 下的文件移到 raw/ 的其他子目录 */
export function checkMoveRule(from: string, to: string) {
  if (!from.startsWith("raw/inbox/")) throw new KbError(403, `只能移动 raw/inbox/ 下的文件：${from}`);
  if (!to.startsWith("raw/") || to.startsWith("raw/inbox/")) throw new KbError(403, `只能移到 raw/ 的其他子目录：${to}`);
  // 目标必须在某个子目录里，不能直接放在 raw/ 根下
  if (to.split("/").length < 3) throw new KbError(403, `只能移到 raw/ 的其他子目录：${to}`);
}

/** 目录树里要隐藏的路径：.git、.obsidian、.trash 以及所有点文件 */
export function isHiddenPath(rel: string): boolean {
  return rel.split("/").some((seg) => seg.startsWith("."));
}
