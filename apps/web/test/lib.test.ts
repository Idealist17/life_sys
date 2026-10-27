// 网页里的纯函数：知识库路径/目录树/搜索片段，对话流事件归并。
import { describe, expect, test } from "bun:test";
import type { ChatMessage, KbEntry } from "@life/shared";
import { applyChatEvent, pendingConfirm } from "../src/lib/chat.ts";
import { ancestorFolders, buildKbTree, defaultKbPath, kbAssetHref, kbHref, resolveRelative, splitSnippet } from "../src/lib/kb.ts";

const entry = (path: string, isAsset = false): KbEntry => ({
  path,
  title: path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""),
  area: path.startsWith("wiki/") ? "wiki" : path.startsWith("raw/") ? "raw" : "other",
  type: null,
  updatedAt: "2026-10-27T00:00:00Z",
  size: 1,
  isAsset,
});

describe("kb", () => {
  test("kbHref 逐段编码，保留斜杠和标题锚点", () => {
    expect(kbHref("wiki/concepts/三层 能力.md")).toBe("/kb/wiki/concepts/%E4%B8%89%E5%B1%82%20%E8%83%BD%E5%8A%9B.md");
    expect(kbHref("wiki/a.md", "第一节")).toBe(`/kb/wiki/a.md#${encodeURIComponent("第一节")}`);
    expect(kbAssetHref("raw/assets/a b.png")).toBe("/api/kb/asset?path=raw%2Fassets%2Fa%20b.png");
  });

  test("resolveRelative 按当前目录解析，外部链接和越界返回 null", () => {
    expect(resolveRelative("wiki/sources/x.md", "../concepts/a.md")).toBe("wiki/concepts/a.md");
    expect(resolveRelative("wiki/x.md", "./assets/%E5%9B%BE.png")).toBe("wiki/assets/图.png");
    expect(resolveRelative("wiki/x.md", "https://example.com")).toBeNull();
    expect(resolveRelative("wiki/x.md", "/kb/wiki/a.md")).toBeNull();
    expect(resolveRelative("wiki/x.md", "#标题")).toBeNull();
    expect(resolveRelative("x.md", "../../etc/passwd")).toBeNull();
  });

  test("buildKbTree 按区域分组、文件夹在前、index.md 置顶", () => {
    const roots = buildKbTree([
      entry("wiki/concepts/b.md"),
      entry("wiki/log.md"),
      entry("wiki/index.md"),
      entry("raw/inbox/2026-10-27-x.md"),
      entry("plans/p.md"),
      entry("AGENTS.md"),
    ]);
    expect(roots.wiki.files.map((f) => f.path)).toEqual(["wiki/index.md", "wiki/log.md"]);
    expect(roots.wiki.folders.map((f) => f.path)).toEqual(["wiki/concepts"]);
    expect(roots.raw.folders[0]!.path).toBe("raw/inbox");
    expect(roots.other.files.map((f) => f.path)).toEqual(["AGENTS.md"]);
    expect(roots.other.folders.map((f) => f.path)).toEqual(["plans"]);
    expect(ancestorFolders("wiki/concepts/b.md")).toEqual(["wiki", "wiki/concepts"]);
    expect(defaultKbPath([entry("wiki/a.md"), entry("wiki/index.md")])).toBe("wiki/index.md");
    expect(defaultKbPath([entry("wiki/a.md")])).toBeNull();
  });

  test("splitSnippet 拆出 [[[命中]]]", () => {
    expect(splitSnippet("前面[[[能力]]]中间[[[三层]]]")).toEqual([
      { text: "前面", hit: false },
      { text: "能力", hit: true },
      { text: "中间", hit: false },
      { text: "三层", hit: true },
    ]);
    expect(splitSnippet("没有命中")).toEqual([{ text: "没有命中", hit: false }]);
  });
});

describe("chat", () => {
  const user = (clientId: string, id = `local-${clientId}`): ChatMessage => ({
    id,
    conversationId: "c1",
    role: "user",
    blocks: [{ type: "text", text: "hi" }],
    provider: null,
    clientId,
    createdAt: "2026-10-27T00:00:00Z",
  });
  const call = (status: "awaiting_confirm" | "done" | "running") =>
    ({ type: "tool_call", id: "t1", name: "create_goal", input: { title: "x" }, status, output: null }) as const;

  test("流事件按顺序归并：本地消息被替换，文本增量拼接，工具状态更新", () => {
    let m: ChatMessage[] = [user("k1")];
    m = applyChatEvent(m, { type: "user_message", message: user("k1", "u1") }, "c1");
    expect(m.map((x) => x.id)).toEqual(["u1"]);
    m = applyChatEvent(m, { type: "assistant_start", messageId: "a1" }, "c1");
    m = applyChatEvent(m, { type: "text_delta", messageId: "a1", text: "你" }, "c1");
    m = applyChatEvent(m, { type: "text_delta", messageId: "a1", text: "好" }, "c1");
    m = applyChatEvent(m, { type: "tool_call", messageId: "a1", call: call("running") }, "c1");
    m = applyChatEvent(m, { type: "awaiting_confirm", messageId: "a1", callIds: ["t1"] }, "c1");
    expect(m[1]!.blocks).toEqual([{ type: "text", text: "你好" }, call("awaiting_confirm")]);
    expect(pendingConfirm(m)).toEqual({ messageId: "a1", calls: [call("awaiting_confirm")] });

    m = applyChatEvent(m, { type: "tool_update", messageId: "a1", call: call("done") }, "c1");
    m = applyChatEvent(m, { type: "text_delta", messageId: "a1", text: "建好了" }, "c1");
    expect(m[1]!.blocks).toEqual([{ type: "text", text: "你好" }, call("done"), { type: "text", text: "建好了" }]);
    expect(pendingConfirm(m)).toBeNull();
  });
});
