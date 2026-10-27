// 离线队列：记录 / 日记 / 投喂先存本地（带 clientId），联网或回到前台时补发。
// 服务器按 clientId 去重，所以重复发送是安全的。存储通过 KeyValueStore 注入，不直接依赖 AsyncStorage。
import type { CreateLogInput, JournalInput } from "@life/shared";
import { ApiError, isRetryable, type Api, type KbInboxRequest } from "./api.ts";

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export type QueuedOp =
  | { kind: "log"; input: CreateLogInput & { clientId: string } }
  | { kind: "journal"; input: JournalInput & { clientId: string } }
  | { kind: "inbox"; input: KbInboxRequest };

export type QueueItem = QueuedOp & {
  clientId: string;
  /** 给列表显示的一句话 */
  label: string;
  createdAt: string;
  attempts: number;
  /** 最近一次失败原因 */
  lastError: string | null;
  /** 服务器拒收（4xx，非 401）：不再自动重试，等用户删除 */
  dead: boolean;
};

export const QUEUE_KEY = "life.queue.v1";

export interface FlushResult {
  sent: number;
  failed: number;
  remaining: number;
  /** 碰到 401：token 失效，停止补发 */
  unauthorized: boolean;
}

export function labelOf(op: QueuedOp): string {
  const cut = (s: string) => (s.length > 30 ? `${s.slice(0, 30)}…` : s);
  switch (op.kind) {
    case "log":
      return `记录：${cut(op.input.content)}`;
    case "journal":
      return `日记：心情 ${op.input.mood}`;
    case "inbox":
      return `投喂：${cut(op.input.title || op.input.url || op.input.text || op.input.file?.name || "图片")}`;
  }
}

async function send(api: Api, op: QueuedOp): Promise<void> {
  switch (op.kind) {
    case "log":
      await api.createLog(op.input);
      return;
    case "journal":
      await api.createJournal(op.input);
      return;
    case "inbox":
      await api.kbInbox(op.input);
      return;
  }
}

export function createQueue(store: KeyValueStore, now: () => Date = () => new Date()) {
  let items: QueueItem[] | null = null;
  let flushing: Promise<FlushResult> | null = null;
  const listeners = new Set<(items: QueueItem[]) => void>();
  // 所有读写串行，避免并发 enqueue 互相覆盖
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const p = chain.then(f, f);
    chain = p.catch(() => undefined);
    return p;
  };

  async function load(): Promise<QueueItem[]> {
    if (items) return items;
    try {
      const raw = await store.getItem(QUEUE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      items = Array.isArray(parsed) ? (parsed as QueueItem[]) : [];
    } catch {
      items = [];
    }
    return items;
  }

  async function save(next: QueueItem[]) {
    items = next;
    await store.setItem(QUEUE_KEY, JSON.stringify(next));
    for (const l of listeners) l(next);
  }

  return {
    list: () => serial(load),

    subscribe(fn: (items: QueueItem[]) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    /** 同一 clientId 只保留一份 */
    enqueue: (op: QueuedOp) =>
      serial(async () => {
        const cur = await load();
        const clientId = op.input.clientId;
        if (cur.some((i) => i.clientId === clientId)) return;
        const item = {
          ...op,
          clientId,
          label: labelOf(op),
          createdAt: now().toISOString(),
          attempts: 0,
          lastError: null,
          dead: false,
        } as QueueItem;
        await save([...cur, item]);
      }),

    remove: (clientId: string) =>
      serial(async () => {
        const cur = await load();
        await save(cur.filter((i) => i.clientId !== clientId));
      }),

    /** 按入队顺序逐条补发。网络类错误停在原处等下次；4xx 标记 dead 后继续下一条 */
    flush(api: Api): Promise<FlushResult> {
      if (flushing) return flushing;
      flushing = serial(async () => {
        const result: FlushResult = { sent: 0, failed: 0, remaining: 0, unauthorized: false };
        let cur = (await load()).slice();
        for (const item of cur.slice()) {
          if (item.dead) continue;
          try {
            await send(api, item);
            cur = cur.filter((i) => i.clientId !== item.clientId);
            result.sent++;
            await save(cur);
          } catch (e) {
            result.failed++;
            const msg = e instanceof Error ? e.message : String(e);
            const unauthorized = e instanceof ApiError && e.status === 401;
            const dead = !unauthorized && !isRetryable(e);
            cur = cur.map((i) =>
              i.clientId === item.clientId ? { ...i, attempts: i.attempts + 1, lastError: msg, dead } : i,
            );
            await save(cur);
            if (unauthorized) {
              result.unauthorized = true;
              break;
            }
            // 离线或服务器出错：后面的大概率也失败，等下次再发
            if (!dead) break;
          }
        }
        result.remaining = cur.length;
        return result;
      }).finally(() => {
        flushing = null;
      });
      return flushing;
    },
  };
}

export type OfflineQueue = ReturnType<typeof createQueue>;

/**
 * 先直接发；连不上（或 5xx）就进队列，返回 "queued"。4xx 照常抛出给界面显示。
 */
export async function sendOrQueue(api: Api, queue: OfflineQueue, op: QueuedOp): Promise<"sent" | "queued"> {
  try {
    await send(api, op);
    return "sent";
  } catch (e) {
    if (!isRetryable(e)) throw e;
    await queue.enqueue(op);
    return "queued";
  }
}
