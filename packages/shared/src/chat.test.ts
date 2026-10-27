import { describe, expect, test } from "bun:test";
import { createSseParser, needsConfirm, parseChatEvent } from "./chat.ts";

describe("sse", () => {
  test("跨块拼接、多行 data、注释、结尾无空行", () => {
    const got: string[] = [];
    const p = createSseParser((d) => got.push(d));
    p.push(': ping\n\ndata: {"type":"do');
    p.push('ne"}\n\ndata: a\ndata: b\r\n\r\n');
    p.push("data: tail");
    p.end();
    expect(got).toEqual(['{"type":"done"}', "a\nb", "tail"]);
    expect(parseChatEvent(got[0]!)).toEqual({ type: "done" });
    expect(parseChatEvent("a\nb")).toBeNull();
  });

  test("确认规则", () => {
    expect(needsConfirm("create_goal", {})).toBe(true);
    expect(needsConfirm("adjust_progress", { field: "weight" })).toBe(true);
    expect(needsConfirm("adjust_progress", { field: "currentValue" })).toBe(false);
    expect(needsConfirm("add_log", {})).toBe(false);
  });
});
