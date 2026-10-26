import { describe, expect, test } from "bun:test";
import { annotateRefs, formatRefs } from "../src/format.ts";

const ctx = { machine: "laptop-b", timeZone: "Asia/Shanghai" };

describe("refs 可读性", () => {
  test("只有同一台机器的文件标为可读", () => {
    const refs = annotateRefs(
      [
        { machine: "laptop-b", path: "notes/a.md" },
        { machine: "desktop-a", workspace: "proj", path: "src/x.ts" },
      ],
      ctx,
    );
    expect(refs.map((r) => r.readableHere)).toEqual([true, false]);
  });

  test("别的机器的文件在文字里明确说明读不到", () => {
    const t = formatRefs([{ machine: "desktop-a", workspace: "proj", path: "src/x.ts" }], ctx);
    expect(t).toContain("readable_here=false");
    expect(t).toContain("该文件在 desktop-a 上，当前机器无法读取，只能依据摘要");
    expect(t).toContain("desktop-a:proj/src/x.ts");
  });
});
