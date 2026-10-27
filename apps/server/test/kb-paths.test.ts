import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMoveRule, checkWriteRule, KbError, resolveKbPath } from "../src/services/kb-paths.ts";
import { cleanupTempDirs, makeKb, tempDir } from "./kb-helpers.ts";

afterAll(cleanupTempDirs);

const status = (fn: () => unknown): number | null => {
  try {
    fn();
    return null;
  } catch (err) {
    if (err instanceof KbError) return err.status;
    throw err;
  }
};

describe("resolveKbPath", () => {
  const root = tempDir();
  mkdirSync(join(root, "wiki"));
  writeFileSync(join(root, "wiki/a.md"), "a");

  test("合法路径", () => {
    expect(resolveKbPath(root, "wiki/a.md")).toEqual({ rel: "wiki/a.md", abs: join(root, "wiki/a.md") });
    expect(resolveKbPath(root, "wiki/新文件.md").rel).toBe("wiki/新文件.md");
  });

  test.each([
    "/etc/passwd",
    "../x.md",
    "wiki/../../x.md",
    "wiki/./a.md",
    "wiki//a.md",
    "wiki\\a.md",
    "wiki/a.md\0",
    "C:/x.md",
    ".git/config",
    "wiki/.git/HEAD",
    ".GIT/config",
    ".obsidian/workspace.json",
    "",
  ])("拒绝 %p", (p) => {
    expect(status(() => resolveKbPath(root, p))).not.toBeNull();
  });

  test("符号链接逃出 vault：读写都拒绝", () => {
    const outside = tempDir("life-outside-");
    writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(outside, join(root, "wiki/link"));
    symlinkSync(join(outside, "secret.md"), join(root, "wiki/secret.md"));
    expect(status(() => resolveKbPath(root, "wiki/link/secret.md"))).toBe(403);
    expect(status(() => resolveKbPath(root, "wiki/secret.md"))).toBe(403);
    expect(status(() => resolveKbPath(root, "wiki/link/new.md", { strict: true }))).toBe(403);
  });

  test("vault 内的符号链接：读可以，写不行", () => {
    mkdirSync(join(root, "raw"));
    symlinkSync(join(root, "raw"), join(root, "wiki/to-raw"));
    expect(resolveKbPath(root, "wiki/to-raw/x.md").rel).toBe("wiki/to-raw/x.md");
    expect(status(() => resolveKbPath(root, "wiki/to-raw/x.md", { strict: true }))).toBe(403);
  });
});

test("写规则：wiki 新建覆盖，raw 只新建，其他拒绝", () => {
  expect(status(() => checkWriteRule("wiki/a.md", "create"))).toBeNull();
  expect(status(() => checkWriteRule("wiki/a.md", "overwrite"))).toBeNull();
  expect(status(() => checkWriteRule("raw/inbox/a.md", "create"))).toBeNull();
  expect(status(() => checkWriteRule("raw/inbox/a.md", "overwrite"))).toBe(409);
  expect(status(() => checkWriteRule("plans/a.md", "create"))).toBe(403);
  expect(status(() => checkWriteRule("AGENTS.md", "overwrite"))).toBe(403);
  expect(status(() => checkWriteRule("wikiX/a.md", "create"))).toBe(403);
});

test("移动规则：只能 raw/inbox → raw/其他子目录", () => {
  expect(status(() => checkMoveRule("raw/inbox/a.md", "raw/articles/a.md"))).toBeNull();
  expect(status(() => checkMoveRule("raw/inbox/a.md", "raw/a.md"))).toBe(403);
  expect(status(() => checkMoveRule("raw/inbox/a.md", "raw/inbox/b.md"))).toBe(403);
  expect(status(() => checkMoveRule("raw/inbox/a.md", "wiki/a.md"))).toBe(403);
  expect(status(() => checkMoveRule("raw/articles/a.md", "raw/other/a.md"))).toBe(403);
  expect(status(() => checkMoveRule("wiki/a.md", "raw/articles/a.md"))).toBe(403);
});

describe("KbWriter 经过路径检查", () => {
  test("穿越、符号链接、.git 写入都被拒绝，什么也没提交", async () => {
    const outside = tempDir("life-outside-");
    const { kb, dir } = await makeKb({ files: { "wiki/a.md": "# A\n" } });
    symlinkSync(outside, join(dir, "wiki/out"));
    for (const p of ["../escape.md", "/tmp/x.md", "wiki/out/x.md", ".git/hooks/post-commit", "wiki/../.git/config"]) {
      await expect(kb.transaction("bad", (w) => w.write(p, "x"))).rejects.toBeInstanceOf(KbError);
    }
    expect((await kb.tree()).head).toBeNull();
  });
});
