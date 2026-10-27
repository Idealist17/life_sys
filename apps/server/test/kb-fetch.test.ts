import { describe, expect, test } from "bun:test";
import { assertPublicUrl, FetchBlockedError, fetchPage, htmlToText, isBlockedIp, type FetchFn, type LookupFn } from "../src/services/kb-fetch.ts";

describe("isBlockedIp", () => {
  test.each([
    "0.0.0.0",
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%en0",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:7f00:1::",
    "not-an-ip",
  ])("拦截 %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  test.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.169.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "2002:808:808::"])(
    "放行 %s",
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );
});

describe("assertPublicUrl", () => {
  const publicDns: LookupFn = async () => ["93.184.216.34"];

  test.each([
    "http://localhost/",
    "http://LOCALHOST:8787/api",
    "http://foo.localhost/",
    "http://127.0.0.1:8787/api/kb/tree",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://10.0.0.5/",
    "http://169.254.169.254/latest/meta-data/",
    "http://2130706433/", // 127.0.0.1 的十进制写法
    "http://0x7f.1/",
    "ftp://example.com/",
    "file:///etc/passwd",
    "http://user:pw@example.com/",
  ])("拒绝 %s", async (url) => {
    await expect(assertPublicUrl(url, publicDns)).rejects.toBeInstanceOf(FetchBlockedError);
  });

  test("域名解析出的任何一个地址是内网就拒绝", async () => {
    await expect(assertPublicUrl("https://evil.example/", async () => ["93.184.216.34", "10.0.0.1"])).rejects.toBeInstanceOf(FetchBlockedError);
    await expect(assertPublicUrl("https://evil.example/", async () => [])).rejects.toBeInstanceOf(FetchBlockedError);
    await expect(assertPublicUrl("https://evil.example/", async () => { throw new Error("NXDOMAIN"); })).rejects.toBeInstanceOf(FetchBlockedError);
  });

  test("公网地址放行", async () => {
    expect((await assertPublicUrl("https://example.com/a?b=1", publicDns)).href).toBe("https://example.com/a?b=1");
    expect((await assertPublicUrl("http://1.1.1.1/", publicDns)).hostname).toBe("1.1.1.1");
  });
});

describe("fetchPage", () => {
  const dns: Record<string, string[]> = { "good.example": ["93.184.216.34"], "other.example": ["93.184.216.35"], "internal.example": ["192.168.0.10"] };
  const lookup: LookupFn = async (h) => dns[h] ?? [];
  const html = (body: string, headers: Record<string, string> = {}) =>
    new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

  test("HTML 转文本，保留标题", async () => {
    const calls: string[] = [];
    const fetch: FetchFn = async (url, init) => {
      calls.push(url);
      expect(init.redirect).toBe("manual");
      return html("<html><head><title>长期 &amp; 主义</title><style>x{}</style></head><body><script>alert(1)</script><h1>标题</h1><p>第一段&nbsp;文字</p><ul><li>甲</li><li>乙</li></ul></body></html>");
    };
    const page = await fetchPage("https://good.example/post", { lookup, fetch });
    expect(calls).toEqual(["https://good.example/post"]);
    expect(page.title).toBe("长期 & 主义");
    expect(page.text).toBe("标题\n\n第一段 文字\n\n- 甲\n- 乙");
    expect(page.text).not.toContain("alert");
  });

  test("重定向逐跳检查，跳到内网就拒绝", async () => {
    const fetch: FetchFn = async (url) => {
      if (url === "https://good.example/a") return new Response(null, { status: 302, headers: { location: "https://other.example/b" } });
      if (url === "https://other.example/b") return new Response(null, { status: 301, headers: { location: "http://internal.example/admin" } });
      throw new Error(`不该请求 ${url}`);
    };
    await expect(fetchPage("https://good.example/a", { lookup, fetch })).rejects.toBeInstanceOf(FetchBlockedError);

    const toLoopback: FetchFn = async () => new Response(null, { status: 307, headers: { location: "http://127.0.0.1:8787/api/kb/tree" } });
    await expect(fetchPage("https://good.example/a", { lookup, fetch: toLoopback })).rejects.toBeInstanceOf(FetchBlockedError);
  });

  test("相对重定向能跟，超过 3 次报错", async () => {
    let n = 0;
    const fetch: FetchFn = async (url) => {
      n++;
      if (url.endsWith("/final")) return html("<title>终点</title>ok");
      return new Response(null, { status: 302, headers: { location: "/final" } });
    };
    expect((await fetchPage("https://good.example/start", { lookup, fetch })).url).toBe("https://good.example/final");
    expect(n).toBe(2);

    const loop: FetchFn = async () => new Response(null, { status: 302, headers: { location: "/again" } });
    await expect(fetchPage("https://good.example/x", { lookup, fetch: loop })).rejects.toThrow("重定向超过 3 次");
  });

  test("超过大小上限中止", async () => {
    const big = "x".repeat(2000);
    const fetch: FetchFn = async () => new Response(big, { headers: { "content-type": "text/plain" } });
    await expect(fetchPage("https://good.example/", { lookup, fetch, maxBytes: 1000 })).rejects.toThrow("超过");
  });

  test("超时", async () => {
    const fetch: FetchFn = (_url, init) =>
      new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    await expect(fetchPage("https://good.example/", { lookup, fetch, timeoutMs: 20 })).rejects.toThrow("抓取超时");
  });

  test("非 2xx 和不支持的类型报错", async () => {
    await expect(fetchPage("https://good.example/", { lookup, fetch: async () => new Response("no", { status: 404 }) })).rejects.toThrow("404");
    await expect(
      fetchPage("https://good.example/", { lookup, fetch: async () => new Response("x", { headers: { "content-type": "application/pdf" } }) }),
    ).rejects.toThrow("不支持");
  });

  test("按 meta charset 解码（GBK）", async () => {
    const head = new TextEncoder().encode('<meta charset="gbk"><title>');
    const body = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]); // 你好
    const tail = new TextEncoder().encode("</title>");
    const fetch: FetchFn = async () => new Response(new Uint8Array([...head, ...body, ...tail]), { headers: { "content-type": "text/html" } });
    expect((await fetchPage("https://good.example/", { lookup, fetch })).title).toBe("你好");
  });
});

test("htmlToText 解数字实体", () => {
  expect(htmlToText("<p>&#20320;&#x597D;&lt;b&gt;</p>").text).toBe("你好<b>");
});
