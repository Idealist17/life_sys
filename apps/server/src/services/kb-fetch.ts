// 投喂链接时服务器去抓网页。防 SSRF：只允许 http/https，域名解析出的所有地址都必须是公网地址，
// 重定向手动跟随并逐跳重新检查。残留风险：检查和真正连接之间 DNS 可能变化（rebinding），
// 这里不做 IP 钉死；接口只对已登录的用户开放。
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export const FETCH_TIMEOUT_MS = 20_000;
export const FETCH_MAX_BYTES = 5 * 1024 * 1024;
export const FETCH_MAX_REDIRECTS = 3;

export class FetchBlockedError extends Error {}

export type LookupFn = (host: string) => Promise<string[]>;
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

const defaultLookup: LookupFn = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

function v4Parts(ip: string): number[] | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function blockedV4([a, b, c]: number[]): boolean {
  return (
    a === 0 || // 0.0.0.0/8 未指定
    a === 10 || // 私网
    a === 127 || // 回环
    (a === 100 && b! >= 64 && b! <= 127) || // 100.64/10 CGNAT
    (a === 169 && b === 254) || // 链路本地（含云元数据 169.254.169.254）
    (a === 172 && b! >= 16 && b! <= 31) || // 私网
    (a === 192 && b === 168) || // 私网
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF 保留、TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // 基准测试
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a! >= 224 // 组播 224/4 和保留 240/4、广播
  );
}

/** 把 IPv6 文本展开成 8 个 16 位整数；不合法返回 null */
function v6Words(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  // 末尾是点分 IPv4（::ffff:1.2.3.4）
  const tail = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const p = v4Parts(tail[2]!);
    if (!p) return null;
    s = `${tail[1]}${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (h: string) => (h ? h.split(":") : []);
  const head = parse(halves[0]!);
  const tailW = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - tailW.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const words = [...head, ...Array(fill).fill("0"), ...tailW];
  if (words.length !== 8 || !words.every((w) => /^[0-9a-f]{1,4}$/.test(w))) return null;
  return words.map((w) => parseInt(w, 16));
}

/** 不允许服务器去连的地址：回环、私网、链路本地、CGNAT、组播、未指定、IPv6 ULA，以及映射/内嵌这些的 IPv6 */
export function isBlockedIp(ip: string): boolean {
  const v4 = v4Parts(ip);
  if (v4) return blockedV4(v4);
  const w = v6Words(ip);
  if (!w) return true; // 看不懂的一律拒绝
  const [w0, w1, w2, w3, w4, w5, w6, w7] = w as [number, number, number, number, number, number, number, number];
  const embedded = [w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff];
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0) {
    if (w5 === 0xffff) return blockedV4(embedded); // ::ffff:a.b.c.d IPv4 映射
    if (w5 === 0) return true; // ::、::1、已废弃的 IPv4 兼容地址
  }
  if (w0 === 0x64 && w1 === 0xff9b) return blockedV4(embedded); // 64:ff9b::/96 NAT64
  if (w0 === 0x2002) return blockedV4([w1 >> 8, w1 & 0xff, w2 >> 8, w2 & 0xff]); // 6to4
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((w0 & 0xffc0) === 0xfec0) return true; // fec0::/10 已废弃的站点本地
  if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (w0 === 0x2001 && w1 === 0x0db8) return true; // 文档地址
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true; // 100::/64 丢弃
  return false;
}

/** 检查 URL 能不能抓：协议、主机解析出的每个地址 */
export async function assertPublicUrl(raw: string | URL, lookup: LookupFn = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchBlockedError("链接格式不对");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchBlockedError("只能抓取 http/https 链接");
  if (url.username || url.password) throw new FetchBlockedError("链接里不能带用户名密码");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new FetchBlockedError("链接没有主机名");
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    if (/^localhost$|\.localhost$/i.test(host)) throw new FetchBlockedError("不能抓取本机地址");
    try {
      addrs = await lookup(host);
    } catch {
      throw new FetchBlockedError(`解析不了域名 ${host}`);
    }
  }
  if (!addrs.length) throw new FetchBlockedError(`解析不了域名 ${host}`);
  if (addrs.some(isBlockedIp)) throw new FetchBlockedError("不能抓取内网或本机地址");
  return url;
}

export interface FetchedPage {
  url: string;
  title: string | null;
  text: string;
  contentType: string;
}

export interface FetchOptions {
  lookup?: LookupFn;
  fetch?: FetchFn;
  timeoutMs?: number;
  maxBytes?: number;
}

/** 抓网页并转成纯文本。被 SSRF 规则拦下抛 FetchBlockedError，其他失败抛 Error */
export async function fetchPage(raw: string, opts: FetchOptions = {}): Promise<FetchedPage> {
  const doFetch: FetchFn = opts.fetch ?? ((u, init) => fetch(u, init));
  const maxBytes = opts.maxBytes ?? FETCH_MAX_BYTES;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS);
  let url = await assertPublicUrl(raw, opts.lookup);
  let res: Response | null = null;
  try {
    for (let hop = 0; ; hop++) {
      res = await doFetch(url.href, {
        redirect: "manual",
        signal,
        headers: { "user-agent": "life_sys/0.1 (+inbox)", accept: "text/html,text/plain,text/markdown;q=0.9,*/*;q=0.5" },
      });
      if (res.status < 300 || res.status >= 400) break;
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc) throw new Error(`重定向没有目标（${res.status}）`);
      if (hop >= FETCH_MAX_REDIRECTS) throw new Error(`重定向超过 ${FETCH_MAX_REDIRECTS} 次`);
      url = await assertPublicUrl(new URL(loc, url), opts.lookup);
    }
    if (!res.ok) throw new Error(`网页返回 ${res.status}`);
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const mime = contentType.split(";")[0]!.trim();
    if (mime && !/^text\/|^application\/(xhtml\+xml|xml|json)$/.test(mime)) throw new Error(`不支持的内容类型 ${mime}`);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > maxBytes) throw new Error(`网页超过 ${Math.round(maxBytes / 1024 / 1024)}MB`);
    const bytes = await readCapped(res, maxBytes);
    const charset = contentType.match(/charset=["']?([\w-]+)/)?.[1];
    const isHtml = !mime || mime.includes("html") || mime.includes("xml");
    const text = decode(bytes, charset, isHtml);
    if (isHtml) {
      const page = htmlToText(text);
      return { url: url.href, title: page.title, text: page.text, contentType: mime || "text/html" };
    }
    return { url: url.href, title: null, text: text.trim(), contentType: mime };
  } catch (err) {
    if (err instanceof FetchBlockedError) throw err;
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) throw new Error("抓取超时");
    throw err;
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new Error(`网页超过 ${Math.round(max / 1024 / 1024)}MB`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function decode(bytes: Uint8Array, charset: string | undefined, sniff: boolean): string {
  let cs = charset;
  if (!cs && sniff) {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
    cs = head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  }
  try {
    return new TextDecoder((cs || "utf-8") as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·", copy: "©" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** 粗糙的 HTML → 文本：去掉 script/style，块级标签换行，剥标签，解实体，保留 <title> */
export function htmlToText(html: string): { title: string | null; text: string } {
  const rawTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = rawTitle ? decodeEntities(rawTitle.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim() || null : null;
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li\s*>/gi, "")
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|h[1-6]|ul|ol|tr|table|blockquote|pre|figure|figcaption|dl|dt|dd|hr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  s = decodeEntities(s)
    .replace(/\r/g, "")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text: s };
}
