// 冒烟测试：真实起一个服务器（内存 SQLite），用 MCP SDK 客户端以子进程方式启动 life_sys MCP，
// 模拟 A、B 两台电脑：A 写入带 refs 的笔记，B 读取时应提示文件在 A 上、读不到。
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApp } from "../../../apps/server/src/app.ts";
import { openDatabase } from "../../../apps/server/src/db/index.ts";
import { createMachine } from "../../../apps/server/src/services/machines.ts";

const ENTRY = join(import.meta.dir, "../src/index.ts");

let server: ReturnType<typeof Bun.serve>;
let url = "";
let tokenA = "";
let tokenB = "";
const clients: Client[] = [];

async function connect(token: string, workspace: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY],
    env: {
      PATH: process.env.PATH ?? "",
      LIFE_SERVER_URL: url,
      LIFE_TOKEN: token,
      LIFE_WORKSPACE: workspace,
      LIFE_CONFIG: "/nonexistent/life_sys.json",
    },
    stderr: "ignore",
  });
  const client = new Client({ name: "smoke", version: "0.0.0" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
}

beforeAll(() => {
  const { db } = openDatabase(":memory:");
  const { app } = createApp({
    db,
    config: {
      password: "smoke-pass",
      timeZone: "Asia/Shanghai",
      dayStartHour: 0,
      cookieSecure: false,
      providers: [],
      analyzer: null,
      webDist: null, vault: { dir: null, remote: null, syncIntervalSec: 0 }, agent: { chat: null, digest: null },
    },
  });
  server = Bun.serve({ port: 0, fetch: app.fetch });
  url = `http://localhost:${server.port}`;
  tokenA = createMachine(db, "desktop-a").token;
  tokenB = createMachine(db, "laptop-b").token;
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  server.stop(true);
});

describe("MCP 冒烟", () => {
  test("tools/list 包含全部工具，get_overview 可用", async () => {
    const a = await connect(tokenA, "proj");
    const { tools } = await a.listTools();
    const names = tools.map((t) => t.name);
    for (const n of [
      "get_overview",
      "list_goals",
      "get_goal",
      "create_goal",
      "update_goal",
      "add_log",
      "list_logs",
      "update_log",
      "adjust_progress",
      "add_journal",
      "list_journal",
      "create_decision",
      "get_decision",
      "add_decision_opinion",
      "consult_models",
      "resolve_decision",
      "list_decisions",
      "save_agent_note",
      "search_notes",
      "get_doc",
      "update_doc",
    ]) {
      expect(names).toContain(n);
    }
    const o = await call(a, "get_overview");
    expect(o.isError).toBe(false);
    expect(o.text).toContain("当前机器：desktop-a");
    expect(o.text).toContain("个人原则 principles");
  }, 20_000);

  test("A 写入带 refs 的笔记，B 读取时 readable_here=false 且有提示", async () => {
    const a = await connect(tokenA, "proj");
    const b = await connect(tokenB, "other");

    const saved = await call(a, "save_agent_note", {
      title: "重构计划",
      summary: "讨论了 src/x.ts 的拆分方案，结论是先拆数据层。",
      refs: [{ path: "src/x.ts", note: "要拆的文件" }],
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain("readable_here=true");

    const fromB = await call(b, "search_notes", { q: "重构" });
    expect(fromB.text).toContain("[来自 desktop-a");
    expect(fromB.text).toContain("desktop-a:proj/src/x.ts");
    expect(fromB.text).toContain("readable_here=false");
    expect(fromB.text).toContain("该文件在 desktop-a 上，当前机器无法读取，只能依据摘要");

    const fromA = await call(a, "search_notes", { q: "重构" });
    expect(fromA.text).toContain("readable_here=true");
  }, 20_000);

  test("目标、记录、进度的完整流程，来源记为调用方机器", async () => {
    const b = await connect(tokenB, "other");
    const parent = await call(b, "create_goal", { title: "读书", important: true });
    const parentId = parent.text.match(/id=([\w-]+)/)![1]!;
    const sub = await call(b, "create_goal", {
      parentId,
      title: "读 100 页",
      kind: "cumulative",
      targetValue: 100,
      unit: "页",
    });
    const subId = sub.text.match(/id=([\w-]+)/)![1]!;

    const clientId = crypto.randomUUID();
    const log1 = await call(b, "add_log", { content: "读了 30 页", goalId: subId, amount: 30, clientId, analyze: false });
    const log2 = await call(b, "add_log", { content: "读了 30 页", goalId: subId, amount: 30, clientId, analyze: false });
    expect(log1.text).toContain("[来自 laptop-b，本机");
    // 同一 clientId 不重复记账
    expect(log2.text.match(/id=([\w-]+)/)![1]).toBe(log1.text.match(/id=([\w-]+)/)![1]);

    const adj = await call(b, "adjust_progress", { goalId: subId, field: "currentValue", delta: 10, reason: "补记" });
    expect(adj.isError).toBe(false);
    expect(adj.text).toContain("累积 40/100页");

    const goal = await call(b, "get_goal", { id: subId });
    expect(goal.text).toContain("补记");

    const noReason = await call(b, "adjust_progress", { goalId: subId, field: "currentValue", delta: 1, reason: "" });
    expect(noReason.isError).toBe(true);
  }, 20_000);

  test("token 无效时工具返回错误而不是崩溃", async () => {
    const bad = await connect("not-a-token", "x");
    const r = await call(bad, "get_overview");
    expect(r.isError).toBe(true);
    expect(r.text).toContain("401");
  }, 20_000);
});
