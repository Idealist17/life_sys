import { describe, expect, test } from "bun:test";
import type { KbEntry } from "@life/shared";
import {
  assetHref,
  bodyToMarkdown,
  buildTree,
  kbHref,
  parseHref,
  resolveRelative,
  rewriteRelativeLinks,
  splitSnippet,
} from "./kb.ts";

const entry = (path: string, title: string, isAsset = false): KbEntry => ({
  path,
  title,
  area: path.startsWith("wiki/") ? "wiki" : path.startsWith("raw/") ? "raw" : "other",
  type: null,
  updatedAt: "2026-10-27T00:00:00Z",
  size: 1,
  isAsset,
});

describe("buildTree", () => {
  test("wiki → raw → other，按目录分组，附件不显示", () => {
    const t = buildTree([
      entry("plans/2026.md", "计划"),
      entry("raw/inbox/a.md", "原稿 A"),
      entry("wiki/concepts/b.md", "乙"),
      entry("wiki/concepts/a.md", "甲"),
      entry("wiki/index.md", "索引"),
      entry("raw/assets/p.png", "p", true),
    ]);
    expect(t.map((s) => s.area)).toEqual(["wiki", "raw", "other"]);
    expect(t[0]!.groups.map((g) => g.dir)).toEqual(["wiki", "wiki/concepts"]);
    expect(t[0]!.groups[1]!.entries.map((e) => e.title)).toEqual(["甲", "乙"]);
    expect(t[1]!.groups).toEqual([{ dir: "raw/inbox", entries: [entry("raw/inbox/a.md", "原稿 A")] }]);
  });
});

describe("splitSnippet", () => {
  test("切出命中片段", () => {
    expect(splitSnippet("前面[[[三层能力]]]中间[[[能力]]]")).toEqual([
      { text: "前面", hit: false },
      { text: "三层能力", hit: true },
      { text: "中间", hit: false },
      { text: "能力", hit: true },
    ]);
    expect(splitSnippet("没有命中")).toEqual([{ text: "没有命中", hit: false }]);
    expect(splitSnippet("坏的[[[标记")).toEqual([{ text: "坏的[[[标记", hit: false }]);
    expect(splitSnippet("")).toEqual([]);
  });
});

describe("links", () => {
  test("kbHref / assetHref 和 parseHref 互逆（含中文、空格、#）", () => {
    const p = "wiki/concepts/三层 能力#1.md";
    expect(parseHref(kbHref(p, "小节"))).toEqual({ kind: "kb", path: p, heading: "小节" });
    expect(parseHref(kbHref(p, null))).toEqual({ kind: "kb", path: p, heading: null });
    expect(parseHref(assetHref("raw/assets/a b.png"))).toEqual({ kind: "asset", path: "raw/assets/a b.png" });
    expect(parseHref("https://x.com")).toEqual({ kind: "external", url: "https://x.com" });
    // react-native-marked 只认 [a-z]+: 的 scheme
    expect(/^[a-z]+:/i.test(kbHref(p, null))).toBe(true);
  });

  test("bodyToMarkdown 用应用内 scheme 输出", () => {
    const paths = ["wiki/concepts/三层能力.md", "raw/assets/p.png"];
    const md = bodyToMarkdown("见 [[三层能力|能力]]，![[p.png]]，[[不存在]]", paths);
    expect(md).toBe(
      `见 [能力](<${kbHref("wiki/concepts/三层能力.md", null)}>)，![p.png](<${assetHref("raw/assets/p.png")}>)，~~不存在~~`,
    );
  });

  test("rewriteRelativeLinks：相对路径按文件目录或 vault 根解析，外链和代码块不动", () => {
    const paths = ["wiki/concepts/b.md", "raw/assets/p.png", "wiki/sources/a.md"];
    const md = [
      "[B](../concepts/b.md#定义) ![图](/raw/assets/p.png) [外](https://x.com) [无](nope.md)",
      "```",
      "[B](../concepts/b.md)",
      "```",
      "![图2](<raw/assets/p.png> \"标题\")",
    ].join("\n");
    const out = rewriteRelativeLinks(md, "wiki/sources/a.md", paths);
    expect(out).toBe(
      [
        `[B](<${kbHref("wiki/concepts/b.md", "定义")}>) ![图](<${assetHref("raw/assets/p.png")}>) [外](https://x.com) [无](nope.md)`,
        "```",
        "[B](../concepts/b.md)",
        "```",
        `![图2](<${assetHref("raw/assets/p.png")}> "标题")`,
      ].join("\n"),
    );
  });

  test("resolveRelative", () => {
    expect(resolveRelative("wiki/sources/a.md", "../concepts/b.md")).toBe("wiki/concepts/b.md");
    expect(resolveRelative("wiki/a.md", "./img/p%20q.png")).toBe("wiki/img/p q.png");
    expect(resolveRelative("wiki/a.md", "/raw/x.md#h")).toBe("raw/x.md");
    expect(resolveRelative("a.md", "../../x.md")).toBeNull();
    expect(resolveRelative("wiki/a.md", "https://x.com")).toBeNull();
    expect(resolveRelative("wiki/a.md", "#heading")).toBeNull();
  });
});
