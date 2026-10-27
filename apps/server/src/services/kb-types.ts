// 知识库服务和消化任务的接口。kb-server 实现 KbService，agent-runtime 实现 DigestRunner；
// 双方只通过这里的类型互相调用，测试里各自用假实现。
import type { KbFile, KbSearchHit, KbTree } from "@life/shared";

export interface KbWriter {
  /**
   * 写文件。权限：wiki/ 可新建和覆盖；raw/ 只能新建（已存在报错）；其他目录一律拒绝。
   * 路径必须是 vault 相对路径，不能含 ..、不能是绝对路径、不能落在 .git/ 里。
   */
  write(path: string, content: string | Uint8Array): Promise<void>;
  /** 只允许 raw/inbox/ 下的文件移到 raw/ 的其他子目录（消化时归档原稿） */
  move(from: string, to: string): Promise<void>;
  /** 本次事务里写过或移动过的路径 */
  readonly touched: readonly string[];
}

export interface KbService {
  tree(): Promise<KbTree>;
  /** 读 markdown 文件；不存在返回 null */
  file(path: string): Promise<KbFile | null>;
  /** 读任意文件原始字节（图片等）；不存在返回 null */
  asset(path: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  search(q: string, limit?: number): Promise<KbSearchHit[]>;
  /** git pull --rebase，并增量更新索引 */
  sync(): Promise<KbTree>;
  /**
   * 写事务：拿锁 → pull → fn 写文件 → 有改动就 commit（message）并 push → 放锁。
   * push 失败重试 3 次仍失败时保留本地提交、记 syncError，不抛错。返回提交 hash（没改动为 null）。
   */
  transaction(message: string, fn: (w: KbWriter) => Promise<void>): Promise<{ commit: string | null; touched: string[] }>;
}

export interface DigestInput {
  jobId: string;
  /** 已保存的原稿路径（raw/inbox/...） */
  rawPath: string;
  title: string;
}

/** 消化一份原稿：在 kb.transaction 里调用，用 writer 写 wiki 页、归档原稿 */
export type DigestRunner = (input: DigestInput, writer: KbWriter) => Promise<void>;
