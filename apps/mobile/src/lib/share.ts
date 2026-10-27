// Android 分享菜单（ACTION_SEND text/plain、image/*）收到的内容 → 投喂表单的初始值。
import { asUrl } from "./ids.ts";
import type { UploadFile } from "./api.ts";

/** expo-share-intent 的 ShareIntent 里我们用到的字段（类型独立声明，免得测试引入原生模块） */
export interface SharedContent {
  type: "media" | "file" | "text" | "weburl" | null;
  text?: string | null;
  webUrl: string | null;
  meta?: { title?: string } | null;
  files: { path: string; mimeType: string; fileName: string; size: number | null }[] | null;
}

export interface InboxDraft {
  title: string;
  text: string;
  url: string;
  file: (UploadFile & { size: number | null }) | null;
}

export const emptyDraft: InboxDraft = { title: "", text: "", url: "", file: null };

/** 服务器接受的附件类型（kb.ts kbInboxInput 注释） */
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function toFileUri(path: string): string {
  return /^[a-z]+:\/\//i.test(path) ? path : `file://${path}`;
}

export function draftFromShare(s: SharedContent): InboxDraft {
  const d: InboxDraft = { ...emptyDraft, title: s.meta?.title ?? "" };
  const text = (s.text ?? "").trim();
  const url = s.webUrl ?? asUrl(text);
  if (url) {
    d.url = url;
    // 「标题 https://…」这类分享：链接外的文字放正文
    const rest = text.replace(url, "").trim();
    if (rest) d.text = rest;
  } else if (text) {
    d.text = text;
  }
  const f = s.files?.[0];
  if (f) {
    d.file = { uri: toFileUri(f.path), name: f.fileName || "shared", type: f.mimeType, size: f.size };
  }
  return d;
}

/** 校验表单，返回错误文案或 null */
export function validateDraft(d: InboxDraft): string | null {
  if (!d.text.trim() && !d.url.trim() && !d.file) return "写点文字、贴个链接或选一张图片";
  if (d.url.trim() && !asUrl(d.url)) return "链接要以 http:// 或 https:// 开头";
  if (d.file) {
    if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(d.file.type)) return `不支持的图片格式：${d.file.type}（支持 png、jpeg、webp）`;
    if (d.file.size !== null && d.file.size > MAX_UPLOAD_BYTES) return "图片超过 10MB";
  }
  return null;
}
