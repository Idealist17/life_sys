import { describe, expect, test } from "bun:test";
import { ApiError, NetworkError, createApi, isRetryable, normalizeBaseUrl, qs } from "./api.ts";

type Call = { url: string; init?: RequestInit };

function mockFetch(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    const c = { url, init };
    calls.push(c);
    return respond(c);
  };
  return { fn, calls };
}

const cfg = { baseUrl: "https://life.example", token: "tok123" };

describe("normalizeBaseUrl", () => {
  test("去掉末尾斜杠，要求 http/https", () => {
    expect(normalizeBaseUrl(" https://life.nebu1a.cloud/ ")).toBe("https://life.nebu1a.cloud");
    expect(normalizeBaseUrl("http://10.0.2.2:8787")).toBe("http://10.0.2.2:8787");
    expect(normalizeBaseUrl("life.nebu1a.cloud")).toBeNull();
    expect(normalizeBaseUrl("ftp://x")).toBeNull();
    expect(normalizeBaseUrl("")).toBeNull();
  });
});

describe("qs", () => {
  test("跳过空值并编码", () => {
    expect(qs({ path: "wiki/概念 a.md", limit: 5, x: undefined, y: "" })).toBe(
      `?path=${encodeURIComponent("wiki/概念 a.md").replace(/%20/g, "+")}&limit=5`,
    );
    expect(qs({})).toBe("");
  });
});

describe("createApi", () => {
  test("带 Bearer，JSON 请求体，解析响应", async () => {
    const m = mockFetch(() => Response.json({ id: "l1" }, { status: 201 }));
    const api = createApi(cfg, { fetch: m.fn });
    const r = await api.createLog({ content: "跑步", goalId: "g1", amount: 1, clientId: "c1" });
    expect(r).toEqual({ id: "l1" } as never);
    const c = m.calls[0]!;
    expect(c.url).toBe("https://life.example/api/logs");
    expect(c.init?.method).toBe("POST");
    const h = c.init?.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer tok123");
    expect(h["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(c.init?.body))).toEqual({ content: "跑步", goalId: "g1", amount: 1, clientId: "c1" });
  });

  test("非 2xx 抛 ApiError，带服务器的 error 文案", async () => {
    const m = mockFetch(() => Response.json({ error: "校验失败", details: [1] }, { status: 400 }));
    const api = createApi(cfg, { fetch: m.fn });
    const e = await api.me().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(400);
    expect((e as ApiError).message).toBe("校验失败");
    expect(isRetryable(e)).toBe(false);
  });

  test("fetch 抛错 → NetworkError，可重试", async () => {
    const api = createApi(cfg, {
      fetch: async () => {
        throw new TypeError("Network request failed");
      },
    });
    const e = await api.overview().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(isRetryable(e)).toBe(true);
    expect(isRetryable(new ApiError(502, "bad gateway"))).toBe(true);
    expect(isRetryable(new ApiError(401, "no"))).toBe(false);
  });

  test("超时 → NetworkError", async () => {
    const api = createApi(cfg, {
      timeoutMs: 20,
      fetch: (_u, init) =>
        new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    const e = await api.me().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect((e as Error).message).toBe("请求超时");
  });

  test("kb 路径参数编码", async () => {
    const m = mockFetch(() => Response.json({}));
    const api = createApi(cfg, { fetch: m.fn });
    await api.kbFile("wiki/concepts/三层能力.md");
    expect(new URL(m.calls[0]!.url).searchParams.get("path")).toBe("wiki/concepts/三层能力.md");
    expect(api.kbAssetUrl("raw/assets/a b.png")).toBe("https://life.example/api/kb/asset?path=raw%2Fassets%2Fa+b.png");
  });

  test("投喂：无文件走 JSON，有文件走 multipart（digest 写成字符串）", async () => {
    const m = mockFetch(() => Response.json({ id: "j1" }, { status: 201 }));
    const appended: [string, unknown][] = [];
    const api = createApi(cfg, {
      fetch: m.fn,
      makeFormData: () => ({ append: (k: string, v: unknown) => appended.push([k, v]) }) as unknown as FormData,
    });
    await api.kbInbox({ url: "https://a.com", digest: true, clientId: "c1" });
    expect(JSON.parse(String(m.calls[0]!.init?.body))).toEqual({ url: "https://a.com", digest: true, clientId: "c1" });

    const file = { uri: "file:///x.jpg", name: "x.jpg", type: "image/jpeg" };
    await api.kbInbox({ text: "图", digest: false, clientId: "c2", file });
    const h = m.calls[1]!.init?.headers as Record<string, string>;
    expect(h["Content-Type"]).toBeUndefined();
    expect(appended).toEqual([
      ["text", "图"],
      ["digest", "false"],
      ["clientId", "c2"],
      ["file", file],
    ]);
  });
});
