import { describe, expect, test } from "bun:test";
import { kbAreaOf, parseWikilinks, resolveWikilink } from "./kb.ts";

const paths = [
  "wiki/index.md",
  "wiki/concepts/三层能力.md",
  "wiki/sources/2026-10-26-认知与行动脱节.md",
  "raw/chats/2026-10-26-分析认知与行动脱节.md",
  "raw/assets/a.png",
  "plans/index.md",
];

describe("wikilink", () => {
  test("解析别名、标题、嵌入", () => {
    const links = parseWikilinks("见 [[三层能力|能力]] 和 [[认知与行动脱节#为什么]]，![[a.png]]，[[ ]]");
    expect(links.map((l) => [l.target, l.heading, l.alias, l.embed])).toEqual([
      ["三层能力", null, "能力", false],
      ["认知与行动脱节", "为什么", null, false],
      ["a.png", null, null, true],
    ]);
  });

  test("按文件名解析，重名取路径最短", () => {
    expect(resolveWikilink("三层能力", paths)).toBe("wiki/concepts/三层能力.md");
    expect(resolveWikilink("index", paths)).toBe("wiki/index.md");
    expect(resolveWikilink("a.png", paths)).toBe("raw/assets/a.png");
    expect(resolveWikilink("不存在", paths)).toBeNull();
  });

  test("含 / 按路径解析，可省略 .md", () => {
    expect(resolveWikilink("raw/chats/2026-10-26-分析认知与行动脱节", paths)).toBe("raw/chats/2026-10-26-分析认知与行动脱节.md");
    expect(resolveWikilink("plans/index.md", paths)).toBe("plans/index.md");
    expect(resolveWikilink("wiki/三层能力", paths)).toBeNull();
  });

  test("区域", () => {
    expect(kbAreaOf("wiki/index.md")).toBe("wiki");
    expect(kbAreaOf("raw/a.md")).toBe("raw");
    expect(kbAreaOf("plans/x.md")).toBe("other");
  });
});

describe("wikilinksToMarkdown", () => {
  test("换成普通链接、嵌入、缺失", async () => {
    const { wikilinksToMarkdown } = await import("./kb.ts");
    const md = wikilinksToMarkdown("见 [[三层能力|能力]]、![[a.png]]、[[没有]]", paths, (p) => `/kb/${p}`, (p) => `/api/kb/asset?path=${p}`);
    expect(md).toBe("见 [能力](</kb/wiki/concepts/三层能力.md>)、![a.png](</api/kb/asset?path=raw/assets/a.png>)、~~没有~~");
  });
});
