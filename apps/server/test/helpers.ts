// 测试工具：内存 SQLite + 假 LLM + 假知识库。
import {
  createSseParser,
  kbAreaOf,
  parseChatEvent,
  parseWikilinks,
  type ChatStreamEvent,
  resolveWikilink,
  type KbEntry,
  type KbFile,
  type KbSearchHit,
  type KbTree,
} from "@life/shared";
import { createApp } from "../src/app.ts";
import type { AppConfig, ProviderConfig } from "../src/config.ts";
import type { Ctx } from "../src/context.ts";
import { openDatabase } from "../src/db/index.ts";
import type { DigestRunner, KbService, KbWriter } from "../src/services/kb-types.ts";
import type { LlmClient, LlmRequest, LlmStreamEvent, LlmStreamRequest } from "../src/services/llm.ts";
import { createMachine } from "../src/services/machines.ts";

export const PASSWORD = "test-password";

/** 一次流式调用的剧本：事件列表，或按请求生成；不带 stop 时自动补 */
export type StreamStep =
  | LlmStreamEvent[]
  | ((req: LlmStreamRequest, provider: ProviderConfig) => LlmStreamEvent[] | Promise<LlmStreamEvent[]>);

export class FakeLlm implements LlmClient {
  prompts: Array<{ provider: string } & LlmRequest> = [];
  /** 每次 stream 调用的请求（messages 已深拷贝） */
  streams: Array<{ provider: string } & LlmStreamRequest> = [];
  /** 按顺序消费；用完后回复「好的」 */
  script: StreamStep[] = [];
  constructor(public respond: (provider: ProviderConfig, req: LlmRequest) => string | Promise<string> = () => "{}") {}
  async complete(provider: ProviderConfig, req: LlmRequest) {
    this.prompts.push({ provider: provider.name, ...req });
    return this.respond(provider, req);
  }
  async *stream(provider: ProviderConfig, req: LlmStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.streams.push({ provider: provider.name, ...req, messages: structuredClone(req.messages) });
    const step = this.script.shift() ?? [FakeLlm.text("好的")];
    const events = typeof step === "function" ? await step(req, provider) : step;
    for (const ev of events) yield ev;
    if (!events.some((e) => e.type === "stop")) {
      yield { type: "stop", reason: events.some((e) => e.type === "tool_call") ? "tool_use" : "end", usage: { inputTokens: 10, outputTokens: 5 } };
    }
  }
  allText() {
    return this.prompts.map((p) => `${p.system}\n${p.user}`).join("\n");
  }
  static text(text: string): LlmStreamEvent {
    return { type: "text", text };
  }
  static call(name: string, input: Record<string, unknown> = {}, id = `call_${name}_${Math.random().toString(36).slice(2, 8)}`): LlmStreamEvent {
    return { type: "tool_call", id, name, input };
  }
}

/** 内存知识库：权限规则和 KbWriter 注释一致，方便测权限报错 */
export class FakeKb implements KbService {
  files = new Map<string, string>();
  transactions: Array<{ message: string; touched: string[] }> = [];
  constructor(initial: Record<string, string> = {}) {
    for (const [p, c] of Object.entries(initial)) this.files.set(p, c);
  }
  private entry(path: string): KbEntry {
    const content = this.files.get(path)!;
    const { frontmatter, body } = splitFrontmatter(content);
    const heading = body.match(/^#\s+(.+)$/m)?.[1];
    return {
      path,
      title: (typeof frontmatter.title === "string" && frontmatter.title) || heading || path.replace(/^.*\//, "").replace(/\.md$/, ""),
      area: kbAreaOf(path),
      type: typeof frontmatter.type === "string" ? frontmatter.type : null,
      updatedAt: "2026-10-27T00:00:00.000Z",
      size: content.length,
      isAsset: !path.endsWith(".md"),
    };
  }
  async tree(): Promise<KbTree> {
    return { entries: [...this.files.keys()].sort().map((p) => this.entry(p)), head: "fakehead", lastSyncAt: null, syncError: null };
  }
  async file(path: string): Promise<KbFile | null> {
    const content = this.files.get(path);
    if (content === undefined || !path.endsWith(".md")) return null;
    const { frontmatter, body } = splitFrontmatter(content);
    const paths = [...this.files.keys()];
    const backlinks = paths
      .filter((p) => p !== path && p.endsWith(".md") && parseWikilinks(this.files.get(p)!).some((l) => resolveWikilink(l.target, paths) === path))
      .map((p) => this.entry(p));
    return {
      entry: this.entry(path),
      frontmatter,
      body,
      outLinks: parseWikilinks(body).map((l) => ({ target: l.target, path: resolveWikilink(l.target, paths) })),
      backlinks,
    };
  }
  async asset(path: string) {
    const content = this.files.get(path);
    return content === undefined ? null : { bytes: new TextEncoder().encode(content), contentType: "text/markdown" };
  }
  async search(q: string, limit = 20): Promise<KbSearchHit[]> {
    return [...this.files.entries()]
      .filter(([, c]) => c.includes(q))
      .slice(0, limit)
      .map(([p, c]) => ({ entry: this.entry(p), snippet: c.slice(Math.max(0, c.indexOf(q) - 10), c.indexOf(q) + q.length + 10).replace(q, `[[[${q}]]]`) }));
  }
  async sync() {
    return this.tree();
  }
  async transaction(message: string, fn: (w: KbWriter) => Promise<void>) {
    const w = this.writer();
    await fn(w);
    const touched = [...w.touched];
    this.transactions.push({ message, touched });
    return { commit: touched.length ? `commit${this.transactions.length}`.padEnd(40, "0") : null, touched };
  }
  /** 和 transaction 里给的 writer 一样的权限规则 */
  writer(): KbWriter {
    const touched: string[] = [];
    const files = this.files;
    return {
      touched,
      async write(path, content) {
        const text = typeof content === "string" ? content : new TextDecoder().decode(content);
        if (path.startsWith("wiki/")) files.set(path, text);
        else if (path.startsWith("raw/")) {
          if (files.has(path)) throw new Error(`没有权限：raw/ 下的文件不能覆盖：${path}`);
          files.set(path, text);
        } else throw new Error(`没有权限：服务器端只能写 wiki/ 和 raw/：${path}`);
        touched.push(path);
      },
      async move(from, to) {
        if (!from.startsWith("raw/inbox/") || !to.startsWith("raw/") || to.startsWith("raw/inbox/")) {
          throw new Error(`没有权限：只能把 raw/inbox/ 下的文件移到 raw/ 的其他子目录`);
        }
        const c = files.get(from);
        if (c === undefined) throw new Error(`文件不存在：${from}`);
        if (files.has(to)) throw new Error(`目标已存在：${to}`);
        files.delete(from);
        files.set(to, c);
        touched.push(from, to);
      },
    };
  }
}

/** 极简 frontmatter：只认 key: value 一行一个 */
function splitFrontmatter(content: string): { frontmatter: Record<string, unknown>; body: string } {
  const m = content.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { frontmatter: {}, body: content };
  const frontmatter: Record<string, unknown> = {};
  for (const line of m[1]!.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) {
      const v = line.slice(i + 1).trim();
      frontmatter[line.slice(0, i).trim()] = v === "true" ? true : v === "false" ? false : v;
    }
  }
  return { frontmatter, body: content.slice(m[0].length) };
}

export function provider(name: string): ProviderConfig {
  return { name, type: "openai", baseUrl: "http://fake", apiKey: `key-${name}`, model: `model-${name}` };
}

export function setup(
  opts: {
    providers?: ProviderConfig[];
    llm?: FakeLlm;
    now?: () => Date;
    kb?: KbService | null;
    agent?: AppConfig["agent"];
    makeDigest?: (ctx: Ctx) => DigestRunner | null;
  } = {},
) {
  const { db, sqlite } = openDatabase(":memory:");
  const config: AppConfig = {
    password: PASSWORD,
    timeZone: "Asia/Shanghai",
    dayStartHour: 0,
    cookieSecure: false,
    providers: opts.providers ?? [],
    analyzer: null,
    webDist: null,
    vault: { dir: null, remote: null, syncIntervalSec: 0 },
    agent: opts.agent ?? { chat: null, digest: null },
  };
  const llm = opts.llm ?? new FakeLlm();
  const { app, ctx, idle } = createApp({ db, config, llm, now: opts.now, kb: opts.kb, makeDigest: opts.makeDigest });

  let cookie = "";
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  };

  /** 以网页身份（cookie）请求 */
  const web = (method: string, path: string, body?: unknown) => req(method, path, body, { cookie });
  /** 以电脑端 agent 身份（Bearer）请求 */
  const agent = (token: string) => (method: string, path: string, body?: unknown) =>
    req(method, path, body, { authorization: `Bearer ${token}` });

  return {
    app,
    ctx,
    db,
    sqlite,
    llm,
    idle,
    req,
    web,
    agent,
    async login() {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      if (res.status !== 200) throw new Error(`login failed ${res.status}`);
      cookie = res.headers.get("set-cookie")!.split(";")[0]!;
      return cookie;
    },
    newMachine(name: string) {
      return createMachine(db, name).token;
    },
  };
}

export type TestEnv = ReturnType<typeof setup>;

/** 发一个返回 SSE 的请求，读完整个流，解析出事件 */
export async function sse(
  t: TestEnv,
  path: string,
  body: unknown,
  auth: { cookie?: string; token?: string } = {},
): Promise<{ status: number; raw: string; events: ChatStreamEvent[]; json: any; contentType: string | null }> {
  const res = await t.app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(auth.cookie ? { cookie: auth.cookie } : {}),
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  const events: ChatStreamEvent[] = [];
  let json: any = null;
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const p = createSseParser((d) => {
      const ev = parseChatEvent(d);
      if (ev) events.push(ev);
    });
    p.push(raw);
    p.end();
  } else {
    try {
      json = JSON.parse(raw);
    } catch {
      json = raw;
    }
  }
  return { status: res.status, raw, events, json, contentType: res.headers.get("content-type") };
}

/** 建一个大目标 + 一个累积型子目标 */
export async function seedCumulative(t: TestEnv, target = 100) {
  const parent = (await t.web("POST", "/api/goals", { title: "读书", important: true })).json;
  const sub = (
    await t.web("POST", "/api/goals", { parentId: parent.id, title: "读完 100 页", kind: "cumulative", targetValue: target, unit: "页" })
  ).json;
  return { parent, sub };
}
