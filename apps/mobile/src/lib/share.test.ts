import { describe, expect, test } from "bun:test";
import { draftFromShare, validateDraft, emptyDraft } from "./share.ts";
import { asUrl, newClientId } from "./ids.ts";

describe("draftFromShare", () => {
  test("浏览器分享链接：标题 + 链接", () => {
    const d = draftFromShare({ type: "weburl", text: "好文章 https://a.com/x", webUrl: "https://a.com/x", meta: { title: "好文章" }, files: null });
    expect(d).toEqual({ title: "好文章", text: "好文章", url: "https://a.com/x", file: null });
  });

  test("纯链接文字识别成 url", () => {
    const d = draftFromShare({ type: "text", text: " https://b.com ", webUrl: null, files: null });
    expect(d.url).toBe("https://b.com");
    expect(d.text).toBe("");
  });

  test("普通文字", () => {
    const d = draftFromShare({ type: "text", text: "一段想法", webUrl: null, files: null });
    expect(d).toEqual({ ...emptyDraft, text: "一段想法" });
  });

  test("图片：路径补 file://，content:// 保留", () => {
    const d = draftFromShare({ type: "media", webUrl: null, files: [{ path: "/data/x.jpg", mimeType: "image/jpeg", fileName: "x.jpg", size: 100 }] });
    expect(d.file).toEqual({ uri: "file:///data/x.jpg", name: "x.jpg", type: "image/jpeg", size: 100 });
    const d2 = draftFromShare({ type: "media", webUrl: null, files: [{ path: "content://media/1", mimeType: "image/png", fileName: "", size: null }] });
    expect(d2.file?.uri).toBe("content://media/1");
    expect(d2.file?.name).toBe("shared");
  });
});

describe("validateDraft", () => {
  test("各种情况", () => {
    expect(validateDraft(emptyDraft)).not.toBeNull();
    expect(validateDraft({ ...emptyDraft, text: "x" })).toBeNull();
    expect(validateDraft({ ...emptyDraft, url: "a.com" })).toContain("http");
    const img = { uri: "file:///a", name: "a", type: "image/jpeg", size: 1 };
    expect(validateDraft({ ...emptyDraft, file: img })).toBeNull();
    expect(validateDraft({ ...emptyDraft, file: { ...img, type: "image/gif" } })).toContain("不支持");
    expect(validateDraft({ ...emptyDraft, file: { ...img, size: 11 * 1024 * 1024 } })).toContain("10MB");
  });
});

describe("ids", () => {
  test("clientId 唯一且在 schema 长度内", () => {
    const a = newClientId();
    const b = newClientId();
    expect(a).not.toBe(b);
    expect(a.startsWith("android-")).toBe(true);
    expect(a.length).toBeLessThanOrEqual(200);
    expect(asUrl("http://x.y/z")).toBe("http://x.y/z");
    expect(asUrl("看看 http://x.y")).toBeNull();
  });
});
