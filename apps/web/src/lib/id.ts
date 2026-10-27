// 客户端生成的 clientId（服务器按它去重）。
// crypto.randomUUID 只在安全上下文（HTTPS / localhost）可用，局域网 http 访问时退回 getRandomValues。
export function newClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
