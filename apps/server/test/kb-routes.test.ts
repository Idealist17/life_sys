import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { schema } from "../src/db/index.ts";
import { inboxDeps } from "../src/routes/kb.ts";
import { RESTART_ERROR, NO_DIGEST_ERROR, recoverKbJobs, slugify } from "../src/services/kb-inbox.ts";
import { FetchBlockedError, fetchPage } from "../src/services/kb-fetch.ts";
import type { DigestRunner } from "../src/services/kb-types.ts";
import { setup } from "./helpers.ts";
import { cleanupTempDirs, git, setupKbApp } from "./kb-helpers.ts";

afterAll(cleanupTempDirs);
const realFetchPage = inboxDeps.fetchPage;
afterEach(() => {
  inboxDeps.fetchPage = realFetchPage;
});

// 2026-10-27 10:00 北京时间
const NOW = () => new Date("2026-10-27T02:00:00Z");

const FILES = {
  "wiki/index.md": "---\ntitle: 索引\n---\n[[三层能力]]\n",
  "wiki/三层能力.md": "# 三层能力\n认知、技能、习惯。\n",
  "raw/assets/p.png": new Uint8Array([1, 2, 3]),
  "raw/assets/x.svg": "<svg onload=alert(1)></svg>",
};

test("没配置知识库：503", async () => {
  const t = setup();
  await t.login();
  for (const [m, p] of [["GET", "/api/kb/tree"], ["GET", "/api/kb/jobs"], ["POST", "/api/kb/inbox"]] as const) {
    const r = await t.web(m, p);
    expect(r.status).toBe(503);
    expect(r.json.error).toBe("知识库未配置");
  }
});

describe("读接口", () => {
  test("需要登录", async () => {
    const t = await setupKbApp({ files: FILES });
    expect((await t.app.request("/api/kb/tree")).status).toBe(401);
  });

  test("tree / file / asset / search", async () => {
    const t = await setupKbApp({ files: FILES });
    const tree = await t.web("GET", "/api/kb/tree");
    expect(tree.status).toBe(200);
    expect(tree.json.entries.map((e: any) => e.path).sort()).toEqual(["raw/assets/p.png", "raw/assets/x.svg", "wiki/index.md", "wiki/三层能力.md"]);

    const file = await t.web("GET", `/api/kb/file?path=${encodeURIComponent("wiki/三层能力.md")}`);
    expect(file.status).toBe(200);
    expect(file.json.entry.title).toBe("三层能力");
    expect(file.json.backlinks.map((e: any) => e.path)).toEqual(["wiki/index.md"]);

    expect((await t.web("GET", "/api/kb/file?path=raw/assets/p.png")).status).toBe(400);
    expect((await t.web("GET", "/api/kb/file?path=wiki/none.md")).status).toBe(404);
    expect((await t.web("GET", "/api/kb/file")).status).toBe(400);
    for (const p of ["../etc/passwd.md", "/etc/x.md", ".git/x.md", "wiki%2F..%2F..%2Fx.md"]) {
      expect([400, 403]).toContain((await t.web("GET", `/api/kb/file?path=${p}`)).status);
    }

    const asset = await t.web("GET", "/api/kb/asset?path=raw/assets/p.png");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("image/png");
    expect(asset.headers.get("cache-control")).toContain("private");
    expect([...asset.bytes]).toEqual([1, 2, 3]);
    const svg = await t.web("GET", "/api/kb/asset?path=raw/assets/x.svg");
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    expect(svg.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await t.web("GET", "/api/kb/asset?path=raw/assets/none.png")).status).toBe(404);
    expect((await t.web("GET", "/api/kb/asset?path=.git/config")).status).toBe(403);

    const s = await t.web("GET", `/api/kb/search?q=${encodeURIComponent("技能、习惯")}`);
    expect(s.json.map((h: any) => h.entry.path)).toEqual(["wiki/三层能力.md"]);
    expect((await t.web("GET", `/api/kb/search?q=${encodeURIComponent("认知")}&limit=5`)).json.length).toBe(1);
    expect((await t.web("GET", "/api/kb/search")).status).toBe(400);

    const sync = await t.web("POST", "/api/kb/sync");
    expect(sync.status).toBe(200);
    expect(sync.json.lastSyncAt).not.toBeNull();
  });
});

describe("投喂", () => {
  test("JSON 文字，digest=false：存原稿、提交、任务直接完成；clientId 去重", async () => {
    const t = await setupKbApp({ now: NOW });
    const r = await t.web("POST", "/api/kb/inbox", { title: "长期主义：复利!", text: "时间是朋友", digest: false, clientId: "c1" });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ status: "done", rawPath: "raw/inbox/2026-10-27-长期主义-复利.md", title: "长期主义：复利!", machineName: "web", clientId: "c1", error: null });
    expect(r.json.changedPaths).toEqual([r.json.rawPath]);
    expect(r.json.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(r.json.finishedAt).not.toBeNull();

    const saved = readFileSync(join(t.dir, r.json.rawPath), "utf8");
    expect(saved).toContain('title: "长期主义：复利!"');
    expect(saved).toContain('source: "web"');
    expect(saved).toContain('createdAt: "2026-10-27T02:00:00.000Z"');
    expect(saved.endsWith("时间是朋友\n")).toBe(true);
    expect(git(t.dir, "log", "-1", "--format=%s").trim()).toBe("inbox | 长期主义：复利!");
    const file = (await t.kb.file(r.json.rawPath))!;
    expect(file.frontmatter).toMatchObject({ title: "长期主义：复利!", source: "web" });

    const again = await t.web("POST", "/api/kb/inbox", { title: "另一个", text: "x", digest: false, clientId: "c1" });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(r.json.id);
    expect(git(t.dir, "rev-list", "--count", "HEAD").trim()).toBe("1");

    // 同名再投一次：加后缀
    const dup = await t.web("POST", "/api/kb/inbox", { title: "长期主义：复利!", text: "又一次", digest: false });
    expect(dup.json.rawPath).toBe("raw/inbox/2026-10-27-长期主义-复利-2.md");
  });

  test("没有标题时取第一行；text 和 url 都没有 400", async () => {
    const t = await setupKbApp({ now: NOW });
    const r = await t.web("POST", "/api/kb/inbox", { text: "\n## 今天读到的\n内容", digest: false });
    expect(r.json.title).toBe("今天读到的");
    expect((await t.web("POST", "/api/kb/inbox", { title: "x" })).status).toBe(400);
    expect((await t.web("POST", "/api/kb/inbox", { text: "x", digest: "no" })).status).toBe(400);
  });

  test("multipart：图片存 raw/assets 并在 raw/inbox 放引用页；digest 字段从字符串转换", async () => {
    const t = await setupKbApp({ now: NOW });
    const form = new FormData();
    form.append("title", "白板照片");
    form.append("text", "周会的白板");
    form.append("digest", "false");
    form.append("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "IMG_1.png", { type: "image/png" }));
    const r = await t.web("POST", "/api/kb/inbox", form);
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("done");
    expect(r.json.rawPath).toBe("raw/inbox/2026-10-27-白板照片.md");
    const stub = readFileSync(join(t.dir, r.json.rawPath), "utf8");
    expect(stub).toContain("![[raw/assets/2026-10-27-白板照片.png]]");
    expect(stub).toContain("周会的白板");
    expect([...readFileSync(join(t.dir, "raw/assets/2026-10-27-白板照片.png"))]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const file = (await t.kb.file(r.json.rawPath))!;
    expect(file.outLinks).toEqual([{ target: "raw/assets/2026-10-27-白板照片.png", path: "raw/assets/2026-10-27-白板照片.png" }]);
  });

  test("multipart：markdown 文件，原有 frontmatter 合并；只传文件也行", async () => {
    const t = await setupKbApp({ now: NOW });
    const form = new FormData();
    form.append("digest", "false");
    form.append("file", new File(["---\ntags: [读书]\ntitle: 旧标题\n---\n# 笔记\n正文\n"], "读书笔记.md", { type: "" }));
    const r = await t.web("POST", "/api/kb/inbox", form);
    expect(r.status).toBe(201);
    expect(r.json.title).toBe("读书笔记");
    const file = (await t.kb.file(r.json.rawPath))!;
    expect(file.frontmatter).toMatchObject({ tags: ["读书"], title: "读书笔记", source: "web" });
    expect(file.body).toContain("# 笔记\n正文");
  });

  test("multipart：不支持的文件类型、超大文件", async () => {
    const t = await setupKbApp({ now: NOW });
    const bad = new FormData();
    bad.append("file", new File(["%PDF"], "a.pdf", { type: "application/pdf" }));
    expect((await t.web("POST", "/api/kb/inbox", bad)).status).toBe(400);

    const big = new FormData();
    big.append("file", new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }));
    expect([400, 413]).toContain((await t.web("POST", "/api/kb/inbox", big)).status);
    expect(existsSync(join(t.dir, "raw"))).toBe(false);
  });

  test("链接：内网和本机地址 400，不保存", async () => {
    const t = await setupKbApp({ now: NOW });
    for (const url of ["http://localhost:8787/api/kb/tree", "http://127.0.0.1/", "http://[::1]/", "http://10.0.0.1/", "http://169.254.169.254/"]) {
      const r = await t.web("POST", "/api/kb/inbox", { url, digest: false });
      expect(r.status).toBe(400);
    }
    expect(existsSync(join(t.dir, "raw"))).toBe(false);
  });

  test("链接：抓到网页存正文；抓取失败也保存链接", async () => {
    const t = await setupKbApp({ now: NOW });
    const urls: string[] = [];
    inboxDeps.fetchPage = async (url) => {
      urls.push(url);
      return { url: "https://example.com/final", title: "一篇好文章", text: "文章正文", contentType: "text/html" };
    };
    const r = await t.web("POST", "/api/kb/inbox", { url: "https://example.com/a", text: "推荐看看", digest: false });
    expect(r.status).toBe(201);
    expect(urls).toEqual(["https://example.com/a"]);
    expect(r.json.title).toBe("一篇好文章");
    const f = (await t.kb.file(r.json.rawPath))!;
    expect(f.frontmatter.url).toBe("https://example.com/final");
    expect(f.body).toContain("推荐看看");
    expect(f.body).toContain("文章正文");

    inboxDeps.fetchPage = async () => {
      throw new Error("网页返回 500");
    };
    const r2 = await t.web("POST", "/api/kb/inbox", { url: "https://down.example/x", digest: false });
    expect(r2.status).toBe(201);
    expect(r2.json.title).toBe("down.example");
    const f2 = (await t.kb.file(r2.json.rawPath))!;
    expect(f2.frontmatter).toMatchObject({ url: "https://down.example/x", fetchError: "网页返回 500" });

    inboxDeps.fetchPage = async () => {
      throw new FetchBlockedError("不能抓取内网或本机地址");
    };
    expect((await t.web("POST", "/api/kb/inbox", { url: "https://rebind.example/", digest: false })).status).toBe(400);
  });
});

describe("消化任务", () => {
  test("digest=true：排队 → 在 kb 事务里跑 DigestRunner → done，记改动和提交", async () => {
    const calls: any[] = [];
    const digest: DigestRunner = async (input, w) => {
      calls.push(input);
      await w.move(input.rawPath, input.rawPath.replace("raw/inbox/", "raw/articles/"));
      await w.write("wiki/sources/复利.md", `---\nby: server-agent\nreviewed: false\n---\n# ${input.title}\n`);
    };
    const t = await setupKbApp({ now: NOW, digest });
    const r = await t.web("POST", "/api/kb/inbox", { title: "复利", text: "复利是第八大奇迹" });
    expect(r.status).toBe(201);
    expect(["queued", "running"]).toContain(r.json.status);
    await t.idle();
    const job = (await t.web("GET", `/api/kb/jobs/${r.json.id}`)).json;
    expect(job).toMatchObject({ status: "done", error: null, changedPaths: ["raw/articles/2026-10-27-复利.md", "wiki/sources/复利.md"] });
    expect(job.commit).toBe(git(t.dir, "rev-parse", "HEAD").trim());
    expect(calls).toEqual([{ jobId: r.json.id, rawPath: "raw/inbox/2026-10-27-复利.md", title: "复利" }]);
    expect(git(t.dir, "log", "--format=%s").trim().split("\n")).toEqual(["ingest | 复利", "inbox | 复利"]);

    const list = await t.web("GET", "/api/kb/jobs?status=done");
    expect(list.json.map((j: any) => j.id)).toEqual([r.json.id]);
    expect((await t.web("GET", "/api/kb/jobs?status=failed")).json).toEqual([]);
    expect((await t.web("GET", "/api/kb/jobs?status=bogus")).status).toBe(400);
    expect((await t.web("GET", "/api/kb/jobs/nope")).status).toBe(404);
  });

  test("消化失败：任务 failed，原稿还在、wiki 没留下半成品；重试成功", async () => {
    let fail = true;
    const digest: DigestRunner = async (input, w) => {
      await w.write("wiki/sources/half.md", "半成品");
      if (fail) throw new Error("模型超时");
      await w.write("wiki/sources/ok.md", input.title);
    };
    const t = await setupKbApp({ now: NOW, digest });
    const r = await t.web("POST", "/api/kb/inbox", { title: "t", text: "x" });
    await t.idle();
    let job = (await t.web("GET", `/api/kb/jobs/${r.json.id}`)).json;
    expect(job).toMatchObject({ status: "failed", error: "模型超时" });
    expect(existsSync(join(t.dir, r.json.rawPath))).toBe(true);
    expect(existsSync(join(t.dir, "wiki/sources/half.md"))).toBe(false);

    fail = false;
    const retry = await t.web("POST", `/api/kb/jobs/${r.json.id}/retry`);
    expect(retry.status).toBe(200);
    expect(["queued", "running"]).toContain(retry.json.status);
    expect(retry.json.error).toBeNull();
    await t.idle();
    job = (await t.web("GET", `/api/kb/jobs/${r.json.id}`)).json;
    expect(job.status).toBe("done");
    expect(job.changedPaths).toEqual(["wiki/sources/half.md", "wiki/sources/ok.md"]);
    expect((await t.web("POST", `/api/kb/jobs/${r.json.id}/retry`)).status).toBe(409);
  });

  test("没有消化模型：任务 failed，原稿保留", async () => {
    const t = await setupKbApp({ now: NOW });
    const r = await t.web("POST", "/api/kb/inbox", { text: "待消化" });
    expect(r.status).toBe(201);
    await t.idle();
    const job = (await t.web("GET", `/api/kb/jobs/${r.json.id}`)).json;
    expect(job).toMatchObject({ status: "failed", error: NO_DIGEST_ERROR });
    expect(existsSync(join(t.dir, job.rawPath))).toBe(true);
  });

  test("重启后 running / queued 的任务标为失败", async () => {
    const t = await setupKbApp({ now: NOW });
    const r = await t.web("POST", "/api/kb/inbox", { text: "x", digest: false });
    t.db.update(schema.kbJobs).set({ status: "running" }).where(eq(schema.kbJobs.id, r.json.id)).run();
    expect(recoverKbJobs(t.db)).toBe(1);
    const job = (await t.web("GET", `/api/kb/jobs/${r.json.id}`)).json;
    expect(job).toMatchObject({ status: "failed", error: RESTART_ERROR });
    expect(recoverKbJobs(t.db)).toBe(0);
  });
});

test("slugify", () => {
  expect(slugify("长期主义：复利!")).toBe("长期主义-复利");
  expect(slugify("Hello, World 2026")).toBe("hello-world-2026");
  expect(slugify("../../etc/passwd")).toBe("etc-passwd");
  expect(slugify("!!!")).toBe("untitled");
  expect([...slugify("字".repeat(100))].length).toBe(60);
});

test("真实 fetchPage 拦截本机地址（不发请求）", async () => {
  await expect(fetchPage("http://127.0.0.1:1/")).rejects.toBeInstanceOf(FetchBlockedError);
  await expect(fetchPage("http://localhost:1/")).rejects.toBeInstanceOf(FetchBlockedError);
});
