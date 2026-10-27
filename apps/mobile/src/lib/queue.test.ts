import { describe, expect, test } from "bun:test";
import { ApiError, NetworkError, type Api } from "./api.ts";
import { QUEUE_KEY, createQueue, sendOrQueue, type KeyValueStore } from "./queue.ts";

function memStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
  };
}

/** 只实现队列用到的三个方法；按 clientId 决定成功或失败 */
function fakeApi(behavior: (clientId: string) => "ok" | "offline" | "bad" | "unauth") {
  const sent: string[] = [];
  const run = async (input: { clientId: string }) => {
    const b = behavior(input.clientId);
    if (b === "offline") throw new NetworkError("Network request failed");
    if (b === "bad") throw new ApiError(400, "校验失败");
    if (b === "unauth") throw new ApiError(401, "未登录");
    sent.push(input.clientId);
    return {};
  };
  const api = { createLog: run, createJournal: run, kbInbox: run } as unknown as Api;
  return { api, sent };
}

const log = (clientId: string) => ({ kind: "log" as const, input: { content: `内容 ${clientId}`, clientId } });

describe("offline queue", () => {
  test("入队持久化，同一 clientId 不重复", async () => {
    const store = memStore();
    const q = createQueue(store);
    await q.enqueue(log("a"));
    await q.enqueue(log("a"));
    await q.enqueue({ kind: "journal", input: { mood: 7, clientId: "b" } });
    const items = await q.list();
    expect(items.map((i) => i.clientId)).toEqual(["a", "b"]);
    expect(items[1]!.label).toBe("日记：心情 7");
    // 新实例从存储读回
    const q2 = createQueue(store);
    expect((await q2.list()).length).toBe(2);
    expect(JSON.parse(store.data.get(QUEUE_KEY)!)).toHaveLength(2);
  });

  test("flush 按顺序发送，成功的移除", async () => {
    const q = createQueue(memStore());
    await q.enqueue(log("a"));
    await q.enqueue(log("b"));
    const { api, sent } = fakeApi(() => "ok");
    const r = await q.flush(api);
    expect(sent).toEqual(["a", "b"]);
    expect(r).toEqual({ sent: 2, failed: 0, remaining: 0, unauthorized: false });
    expect(await q.list()).toEqual([]);
  });

  test("离线时停在第一条，保留后面的", async () => {
    const q = createQueue(memStore());
    await q.enqueue(log("a"));
    await q.enqueue(log("b"));
    const { api, sent } = fakeApi(() => "offline");
    const r = await q.flush(api);
    expect(sent).toEqual([]);
    expect(r.remaining).toBe(2);
    const items = await q.list();
    expect(items[0]!.attempts).toBe(1);
    expect(items[0]!.dead).toBe(false);
    expect(items[1]!.attempts).toBe(0);
  });

  test("4xx 标记 dead，不阻塞后面的；之后 flush 跳过它", async () => {
    const q = createQueue(memStore());
    await q.enqueue(log("bad"));
    await q.enqueue(log("ok"));
    const { api, sent } = fakeApi((id) => (id === "bad" ? "bad" : "ok"));
    const r = await q.flush(api);
    expect(sent).toEqual(["ok"]);
    expect(r.remaining).toBe(1);
    const [dead] = await q.list();
    expect(dead!.dead).toBe(true);
    expect(dead!.lastError).toBe("校验失败");
    await q.flush(api);
    expect(sent).toEqual(["ok"]);
    await q.remove("bad");
    expect(await q.list()).toEqual([]);
  });

  test("401 停止补发并报告", async () => {
    const q = createQueue(memStore());
    await q.enqueue(log("a"));
    await q.enqueue(log("b"));
    const { api } = fakeApi(() => "unauth");
    const r = await q.flush(api);
    expect(r.unauthorized).toBe(true);
    expect(r.remaining).toBe(2);
    expect((await q.list())[0]!.dead).toBe(false);
  });

  test("并发 flush 共用一次", async () => {
    const q = createQueue(memStore());
    await q.enqueue(log("a"));
    const { api, sent } = fakeApi(() => "ok");
    const [r1, r2] = await Promise.all([q.flush(api), q.flush(api)]);
    expect(sent).toEqual(["a"]);
    expect(r1).toBe(r2);
  });

  test("subscribe 收到变化", async () => {
    const q = createQueue(memStore());
    const seen: number[] = [];
    const off = q.subscribe((items) => seen.push(items.length));
    await q.enqueue(log("a"));
    await q.remove("a");
    off();
    await q.enqueue(log("b"));
    expect(seen).toEqual([1, 0]);
  });

  test("sendOrQueue：在线直接发，离线进队列，4xx 抛出", async () => {
    const q = createQueue(memStore());
    const ok = fakeApi(() => "ok");
    expect(await sendOrQueue(ok.api, q, log("a"))).toBe("sent");
    expect(await q.list()).toEqual([]);

    const off = fakeApi(() => "offline");
    expect(await sendOrQueue(off.api, q, log("b"))).toBe("queued");
    expect((await q.list()).map((i) => i.clientId)).toEqual(["b"]);

    const bad = fakeApi(() => "bad");
    await expect(sendOrQueue(bad.api, q, log("c"))).rejects.toBeInstanceOf(ApiError);
    expect((await q.list()).length).toBe(1);
  });

  test("存储里是坏数据时当空队列", async () => {
    const store = memStore();
    store.data.set(QUEUE_KEY, "{oops");
    const q = createQueue(store);
    expect(await q.list()).toEqual([]);
  });
});
