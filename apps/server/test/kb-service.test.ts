import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KbError } from "../src/services/kb.ts";
import { cleanupTempDirs, cloneRemote, git, macPush, makeKb, makeRemote } from "./kb-helpers.ts";

afterAll(cleanupTempDirs);

const VAULT = {
  "AGENTS.md": "# 规则\n",
  "wiki/index.md": "---\ntitle: 索引\ntype: index\n---\n\n- [[三层能力]]\n- [[raw/chats/对话一|对话]]\n- [[不存在的页]]\n",
  "wiki/concepts/三层能力.md": "# 三层能力模型\n\n能力分三层：认知、技能、习惯。见 [[index]]。\n",
  "wiki/sources/bad-yaml.md": "---\ntitle: [unclosed\n---\n正文还在\n",
  "wiki/sources/plain.md": "没有标题的页，提到 [[三层能力#认知]]。\n",
  "raw/chats/对话一.md": "聊到了长期主义和复利。\n",
  "raw/assets/pic.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  ".obsidian/workspace.json": "{}",
  ".trash/old.md": "old",
  "wiki/.hidden.md": "hidden",
};

describe("本地仓库（没有远端）", () => {
  test("目录树：标题、类型、区域、附件、隐藏文件", async () => {
    const { kb, dir } = await makeKb({ files: VAULT });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    const tree = await kb.tree();
    expect(tree.head).toMatch(/^[0-9a-f]{40}$/);
    expect(tree.syncError).toBeNull();
    const by = new Map(tree.entries.map((e) => [e.path, e]));
    expect([...by.keys()].sort()).toEqual(
      ["AGENTS.md", "raw/assets/pic.png", "raw/chats/对话一.md", "wiki/concepts/三层能力.md", "wiki/index.md", "wiki/sources/bad-yaml.md", "wiki/sources/plain.md"].sort(),
    );
    expect(by.get("wiki/index.md")).toMatchObject({ title: "索引", type: "index", area: "wiki", isAsset: false });
    expect(by.get("wiki/concepts/三层能力.md")).toMatchObject({ title: "三层能力模型", type: null });
    expect(by.get("wiki/sources/plain.md")!.title).toBe("plain");
    expect(by.get("wiki/sources/bad-yaml.md")!.title).toBe("bad-yaml");
    expect(by.get("raw/assets/pic.png")).toMatchObject({ isAsset: true, area: "raw", size: 4 });
    expect(by.get("AGENTS.md")!.area).toBe("other");
    // updatedAt 取提交时间
    const commitTime = new Date(git(dir, "log", "-1", "--format=%cI").trim()).toISOString();
    expect(by.get("wiki/index.md")!.updatedAt).toBe(commitTime);
  });

  test("文件：frontmatter、正文、出链、反链；YAML 坏了正文照常", async () => {
    const { kb } = await makeKb({ files: VAULT });
    const idx = (await kb.file("wiki/index.md"))!;
    expect(idx.frontmatter).toEqual({ title: "索引", type: "index" });
    expect(idx.body.startsWith("\n- [[三层能力]]")).toBe(true);
    expect(idx.outLinks).toEqual([
      { target: "三层能力", path: "wiki/concepts/三层能力.md" },
      { target: "raw/chats/对话一", path: "raw/chats/对话一.md" },
      { target: "不存在的页", path: null },
    ]);
    expect(idx.backlinks.map((e) => e.path)).toEqual(["wiki/concepts/三层能力.md"]);

    const concept = (await kb.file("wiki/concepts/三层能力.md"))!;
    expect(concept.backlinks.map((e) => e.path).sort()).toEqual(["wiki/index.md", "wiki/sources/plain.md"]);

    const bad = (await kb.file("wiki/sources/bad-yaml.md"))!;
    expect(bad.frontmatter).toEqual({});
    expect(bad.body).toBe("正文还在\n");

    expect(await kb.file("wiki/missing.md")).toBeNull();
    expect(await kb.file(".obsidian/x.md").catch((e) => e)).toBeInstanceOf(KbError);
    await expect(kb.file("raw/assets/pic.png")).rejects.toBeInstanceOf(KbError);
    expect((await kb.asset("raw/assets/pic.png"))!.contentType).toBe("image/png");
    expect(await kb.asset("raw/assets/none.png")).toBeNull();
  });

  test("搜索：中文 3 字以上走 FTS，1–2 字回落 LIKE，查询里的特殊字符按字面", async () => {
    const { kb } = await makeKb({ files: VAULT });
    const hits = await kb.search("长期主义");
    expect(hits.map((h) => h.entry.path)).toEqual(["raw/chats/对话一.md"]);
    expect(hits[0]!.snippet).toContain("[[[长期主义]]]");

    const short = await kb.search("复利");
    expect(short.map((h) => h.entry.path)).toEqual(["raw/chats/对话一.md"]);
    expect(short[0]!.snippet).toContain("[[[复利]]]");

    // 标题也能搜到
    expect((await kb.search("三层能力模型")).map((h) => h.entry.path)).toContain("wiki/concepts/三层能力.md");
    for (const q of ['"', "a AND", "x*", "(", "%", "_"]) expect(Array.isArray(await kb.search(q))).toBe(true);
    // frontmatter 不进索引
    expect(await kb.search("unclosed")).toEqual([]);
  });

  test("事务：写 wiki、raw 只新建、提交作者、索引增量更新", async () => {
    const { kb, dir } = await makeKb({ files: { "wiki/a.md": "# A\n" } });
    const r1 = await kb.transaction("ingest | 第一篇", async (w) => {
      await w.write("wiki/a.md", "# A\n\n新内容：量子纠缠\n");
      await w.write("raw/inbox/x.md", "原稿");
      expect(w.touched).toEqual(["wiki/a.md", "raw/inbox/x.md"]);
    });
    expect(r1.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(r1.touched).toEqual(["wiki/a.md", "raw/inbox/x.md"]);
    expect(git(dir, "log", "-1", "--format=%an <%ae>|%s").trim()).toBe("life-server <noreply@life.nebu1a.cloud>|ingest | 第一篇");
    expect((await kb.search("量子纠缠")).map((h) => h.entry.path)).toEqual(["wiki/a.md"]);

    // 没改动不提交
    const r2 = await kb.transaction("noop", async (w) => w.write("wiki/a.md", "# A\n\n新内容：量子纠缠\n"));
    expect(r2.commit).toBeNull();

    // raw 不能覆盖
    await expect(kb.transaction("x", (w) => w.write("raw/inbox/x.md", "改"))).rejects.toMatchObject({ status: 409 });
    // 其他目录只读
    await expect(kb.transaction("x", (w) => w.write("plans/p.md", "x"))).rejects.toMatchObject({ status: 403 });
    expect(readFileSync(join(dir, "raw/inbox/x.md"), "utf8")).toBe("原稿");
  });

  test("事务失败：只还原本次碰过的文件，然后抛错", async () => {
    const { kb, dir } = await makeKb({ files: { "wiki/a.md": "# A\n" } });
    await kb.transaction("init", (w) => w.write("wiki/b.md", "b"));
    const head = (await kb.tree()).head;
    writeFileSync(join(dir, "wiki/untouched.md"), "别人的改动");
    await expect(
      kb.transaction("boom", async (w) => {
        await w.write("wiki/a.md", "改坏了");
        await w.write("wiki/new.md", "新的");
        throw new Error("模型挂了");
      }),
    ).rejects.toThrow("模型挂了");
    expect(readFileSync(join(dir, "wiki/a.md"), "utf8")).toBe("# A\n");
    expect(existsSync(join(dir, "wiki/new.md"))).toBe(false);
    expect(readFileSync(join(dir, "wiki/untouched.md"), "utf8")).toBe("别人的改动");
    expect((await kb.tree()).head).toBe(head);
  });

  test("移动：raw/inbox → raw/其他子目录，失败时移回来", async () => {
    const { kb, dir } = await makeKb();
    await kb.transaction("inbox", (w) => w.write("raw/inbox/a.md", "原稿 A"));
    const r = await kb.transaction("ingest", async (w) => {
      await w.move("raw/inbox/a.md", "raw/articles/a.md");
      await w.write("wiki/sources/a.md", "摘要");
    });
    expect(r.touched).toEqual(["raw/articles/a.md", "wiki/sources/a.md"]);
    expect(existsSync(join(dir, "raw/inbox/a.md"))).toBe(false);
    expect(git(dir, "ls-files").trim().split("\n").sort()).toEqual(["raw/articles/a.md", "wiki/sources/a.md"]);

    await kb.transaction("inbox", (w) => w.write("raw/inbox/b.md", "B"));
    await expect(kb.transaction("x", (w) => w.move("raw/articles/a.md", "raw/other/a.md"))).rejects.toMatchObject({ status: 403 });
    await expect(kb.transaction("x", (w) => w.move("raw/inbox/b.md", "wiki/b.md"))).rejects.toMatchObject({ status: 403 });
    await expect(kb.transaction("x", (w) => w.move("raw/inbox/b.md", "raw/articles/a.md"))).rejects.toMatchObject({ status: 409 });
    await expect(kb.transaction("x", (w) => w.move("raw/inbox/nope.md", "raw/articles/n.md"))).rejects.toMatchObject({ status: 404 });
    await expect(
      kb.transaction("x", async (w) => {
        await w.move("raw/inbox/b.md", "raw/articles/b.md");
        throw new Error("后面失败");
      }),
    ).rejects.toThrow("后面失败");
    expect(readFileSync(join(dir, "raw/inbox/b.md"), "utf8")).toBe("B");
    expect(existsSync(join(dir, "raw/articles/b.md"))).toBe(false);
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
  });

  test("同一事务里新建再移走", async () => {
    const { kb, dir } = await makeKb();
    const r = await kb.transaction("x", async (w) => {
      await w.write("raw/inbox/t.md", "t");
      await w.move("raw/inbox/t.md", "raw/articles/t.md");
    });
    expect(r.commit).not.toBeNull();
    expect(git(dir, "ls-files").trim()).toBe("raw/articles/t.md");
  });

  test("事务串行执行", async () => {
    const { kb, dir } = await makeKb();
    const order: string[] = [];
    await Promise.all(
      [1, 2, 3].map((i) =>
        kb.transaction(`t${i}`, async (w) => {
          order.push(`start${i}`);
          await Bun.sleep(5);
          await w.write(`wiki/${i}.md`, String(i));
          order.push(`end${i}`);
        }),
      ),
    );
    expect(order).toEqual(["start1", "end1", "start2", "end2", "start3", "end3"]);
    expect(git(dir, "log", "--format=%s").trim().split("\n")).toEqual(["t3", "t2", "t1"]);
  });
});

describe("有远端（本地 bare 仓库）", () => {
  test("目录不存在时克隆；sync 拉到电脑端的改动并更新索引", async () => {
    const bare = makeRemote({ "wiki/index.md": "# 索引\n" });
    const { kb } = await makeKb({ remote: bare });
    let tree = await kb.tree();
    expect(tree.syncError).toBeNull();
    expect(tree.lastSyncAt).not.toBeNull();
    expect(tree.entries.map((e) => e.path)).toEqual(["wiki/index.md"]);

    const mac = cloneRemote(bare);
    macPush(mac, { "wiki/concepts/复利.md": "# 复利\n\n时间的朋友是复利效应。\n" });
    expect(await kb.search("复利效应")).toEqual([]);
    tree = await kb.sync();
    expect(tree.entries.map((e) => e.path).sort()).toEqual(["wiki/concepts/复利.md", "wiki/index.md"]);
    expect((await kb.search("复利效应")).map((h) => h.entry.path)).toEqual(["wiki/concepts/复利.md"]);

    // 删除也能同步到索引
    git(mac, "rm", "-q", "wiki/concepts/复利.md");
    git(mac, "commit", "-q", "-m", "rm");
    git(mac, "push", "-q", "origin", "HEAD");
    await kb.sync();
    expect(await kb.search("复利效应")).toEqual([]);
  });

  test("事务提交后推送到远端", async () => {
    const bare = makeRemote();
    const { kb } = await makeKb({ remote: bare });
    const r = await kb.transaction("ingest | 推送", (w) => w.write("wiki/x.md", "x"));
    expect(git(bare, "rev-parse", "main").trim()).toBe(r.commit!);
  });

  test("推送被拒：pull --rebase 后重推（电脑端在中间推了一次）", async () => {
    const bare = makeRemote();
    const { kb } = await makeKb({ remote: bare });
    const mac = cloneRemote(bare);
    const r = await kb.transaction("ingest | 冲突重试", async (w) => {
      // 服务器 pull 之后、push 之前，电脑端推了一个提交
      macPush(mac, { "wiki/mac.md": "mac" });
      await w.write("wiki/server.md", "server");
    });
    expect((await kb.tree()).syncError).toBeNull();
    const log = git(bare, "log", "--format=%s", "main").trim().split("\n");
    expect(log.slice(0, 2)).toEqual(["ingest | 冲突重试", "mac edit"]);
    expect(git(bare, "rev-parse", "main").trim()).toBe(r.commit!);
  });

  test("推送一直失败：保留本地提交、记 syncError、不抛错；之后 sync 补推", async () => {
    const bare = makeRemote();
    const { kb, dir } = await makeKb({ remote: bare });
    const r = await kb.transaction("ingest | 离线", async (w) => {
      renameSync(bare, `${bare}.off`);
      await w.write("wiki/offline.md", "离线写的");
    });
    expect(r.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(dir, "log", "-1", "--format=%s").trim()).toBe("ingest | 离线");
    expect((await kb.tree()).syncError).toContain("推送失败");

    renameSync(`${bare}.off`, bare);
    const tree = await kb.sync();
    expect(tree.syncError).toBeNull();
    expect(git(bare, "log", "-1", "--format=%s", "main").trim()).toBe("ingest | 离线");
  });

  test("真冲突：服务器不自动解决，记 syncError，工作区干净", async () => {
    const bare = makeRemote({ "wiki/a.md": "原文\n" });
    const { kb, dir } = await makeKb({ remote: bare });
    const mac = cloneRemote(bare);
    await kb.transaction("server edit", async (w) => {
      macPush(mac, { "wiki/a.md": "电脑改的\n" });
      await w.write("wiki/a.md", "服务器改的\n");
    });
    const tree = await kb.tree();
    expect(tree.syncError).toContain("推送失败");
    expect(readFileSync(join(dir, "wiki/a.md"), "utf8")).toBe("服务器改的\n");
    expect(git(dir, "status", "--porcelain").trim()).toBe("");
    expect(existsSync(join(dir, ".git/rebase-merge"))).toBe(false);
    expect((await kb.sync()).syncError).toContain("冲突");
  });

  test("远端连不上时初始化不抛错，之后能恢复", async () => {
    const bare = makeRemote();
    renameSync(bare, `${bare}.off`);
    const { kb } = await makeKb({ remote: bare });
    const t1 = await kb.tree();
    expect(t1.entries).toEqual([]);
    expect(t1.syncError).toContain("初始化失败");
    await expect(kb.transaction("x", (w) => w.write("wiki/a.md", "a"))).rejects.toMatchObject({ status: 409 });
    renameSync(`${bare}.off`, bare);
    const t2 = await kb.sync();
    expect(t2.syncError).toBeNull();
    expect(t2.entries.map((e) => e.path)).toEqual(["README.md"]);
  });

  test("空的远端仓库：第一次提交能推上去", async () => {
    const bare = makeRemote();
    // 新建一个完全空的 bare 仓库
    const empty = bare.replace(/vault\.git$/, "empty.git");
    git(bare.replace(/\/vault\.git$/, ""), "init", "-q", "--bare", "-b", "main", empty);
    const { kb } = await makeKb({ remote: empty });
    expect((await kb.tree()).syncError).toBeNull();
    const r = await kb.transaction("first", (w) => w.write("wiki/a.md", "a"));
    expect(git(empty, "rev-parse", "main").trim()).toBe(r.commit!);
    const mac = cloneRemote(empty);
    macPush(mac, { "wiki/b.md": "b" });
    expect((await kb.sync()).entries.map((e) => e.path)).toEqual(["wiki/a.md", "wiki/b.md"]);
  });
});
