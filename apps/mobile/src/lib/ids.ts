// clientId：服务器按它去重。不依赖 crypto.randomUUID（Hermes 不一定有）
export function newClientId(prefix = "android"): string {
  const rand = Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0")).join("");
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

const URL_RE = /^https?:\/\/\S+$/i;

/** 分享来的文字是否就是一个链接 */
export function asUrl(text: string): string | null {
  const t = text.trim();
  return URL_RE.test(t) ? t : null;
}
