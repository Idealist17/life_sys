// 测试工具：内存 SQLite + 假 LLM。
import { createApp } from "../src/app.ts";
import type { AppConfig, ProviderConfig } from "../src/config.ts";
import { openDatabase } from "../src/db/index.ts";
import type { LlmClient, LlmRequest } from "../src/services/llm.ts";
import { createMachine } from "../src/services/machines.ts";

export const PASSWORD = "test-password";

export class FakeLlm implements LlmClient {
  prompts: Array<{ provider: string } & LlmRequest> = [];
  constructor(public respond: (provider: ProviderConfig, req: LlmRequest) => string | Promise<string> = () => "{}") {}
  async complete(provider: ProviderConfig, req: LlmRequest) {
    this.prompts.push({ provider: provider.name, ...req });
    return this.respond(provider, req);
  }
  allText() {
    return this.prompts.map((p) => `${p.system}\n${p.user}`).join("\n");
  }
}

export function provider(name: string): ProviderConfig {
  return { name, type: "openai", baseUrl: "http://fake", apiKey: `key-${name}`, model: `model-${name}` };
}

export function setup(opts: { providers?: ProviderConfig[]; llm?: FakeLlm; now?: () => Date } = {}) {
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
    agent: { chat: null, digest: null },
  };
  const llm = opts.llm ?? new FakeLlm();
  const { app, idle } = createApp({ db, config, llm, now: opts.now });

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

/** 建一个大目标 + 一个累积型子目标 */
export async function seedCumulative(t: TestEnv, target = 100) {
  const parent = (await t.web("POST", "/api/goals", { title: "读书", important: true })).json;
  const sub = (
    await t.web("POST", "/api/goals", { parentId: parent.id, title: "读完 100 页", kind: "cumulative", targetValue: target, unit: "页" })
  ).json;
  return { parent, sub };
}
