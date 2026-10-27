// 知识库、投喂、对话三个页面的端到端流程（手机尺寸 390×844）。
// 不需要真服务器：脚本自己用 Bun.serve 托管 apps/web/dist，/api/* 全部用 Playwright 路由拦截按契约 mock，
// 所以服务器那边的 kb / chat 路由还没做完也能跑。
// 覆盖：目录抽屉 → 打开页面 → 点 [[双链]]（客户端跳转）→ 反链 → 搜索高亮 → 同步；
// 投喂（JSON 和带文件的 multipart、重试沿用 clientId）→ 任务轮询到完成 → 失败重试；
// 对话（SSE 流、跳到 /chat/:id、awaiting_confirm 卡片点同意 → /api/chat/confirm）、结束对话、409；
// 知识库未配置（503）。
//
// 用法：先 bun run build，然后
//   bun apps/web/e2e/kb-chat-flow.ts
// 截图存到系统临时目录，结束时打印路径。用 Edge（channel: msedge）。
import { chromium, type Page, type Request, type Route } from "playwright-core";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import type {
  ChatConversation,
  ChatConversationDetail,
  ChatMessage,
  ChatStreamEvent,
  KbEntry,
  KbFile,
  KbJob,
  KbTree,
} from "@life/shared";

const HEADLESS = process.env.HEADED !== "1";
const DIST = normalize(join(import.meta.dir, "../dist") + sep);
if (!existsSync(join(DIST, "index.html"))) {
  console.error("找不到 apps/web/dist/index.html，先运行 bun run build");
  process.exit(2);
}

const shotDir = mkdtempSync(join(tmpdir(), "life-sys-e2e-kb-chat-"));
let shotNo = 0;

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

async function shot(page: Page, name: string) {
  shotNo++;
  await page.screenshot({ path: join(shotDir, `${String(shotNo).padStart(2, "0")}-${name}.png`), fullPage: true });
}

function step(name: string) {
  console.log(`· ${name}`);
}

// ---------- 静态服务器（托管 dist；/api/chat 的 SSE 由它真流式发出） ----------

/** Playwright 拦截到 /api/chat 后把要发的事件放这里，带上 x-e2e-sse 头放行给静态服务器 */
type TimedEvent = { event: ChatStreamEvent; delay: number };
const sseStore = new Map<string, TimedEvent[]>();

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      const token = req.headers.get("x-e2e-sse");
      const events = token ? sseStore.get(token) : undefined;
      if (!events) return Response.json({ error: "e2e：这个接口没有 mock" }, { status: 599 });
      sseStore.delete(token!);
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(ctrl) {
          for (const { event, delay } of events) {
            await Bun.sleep(delay);
            const line = `data: ${JSON.stringify(event)}\n\n`;
            // 故意把一个事件拆成两块发，验证 createSseParser 能拼回来
            const cut = Math.floor(line.length / 2);
            ctrl.enqueue(enc.encode(line.slice(0, cut)));
            await Bun.sleep(5);
            ctrl.enqueue(enc.encode(line.slice(cut)));
          }
          ctrl.close();
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    }
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      rel = "/";
    }
    const p = normalize(join(DIST, rel));
    if (p.startsWith(DIST) && existsSync(p) && statSync(p).isFile()) return new Response(Bun.file(p));
    return new Response(Bun.file(join(DIST, "index.html")), { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
const BASE_URL = `http://127.0.0.1:${server.port}`;

// ---------- mock 数据 ----------

const T0 = "2026-10-27T08:00:00.000Z";
const now = () => new Date().toISOString();

function kbEntry(path: string, title: string, type: string | null = null, isAsset = false): KbEntry {
  const area = path.startsWith("wiki/") ? "wiki" : path.startsWith("raw/") ? "raw" : "other";
  return { path, title, area, type, updatedAt: T0, size: 100, isAsset };
}

const ENTRIES: KbEntry[] = [
  kbEntry("wiki/index.md", "知识库首页"),
  kbEntry("wiki/log.md", "日志"),
  kbEntry("wiki/concepts/三层能力.md", "三层能力", "concept"),
  kbEntry("wiki/sources/邵艾伦对谈.md", "邵艾伦对谈", "source"),
  kbEntry("raw/inbox/2026-10-27-读书笔记.md", "读书笔记"),
  kbEntry("raw/assets/图 1.png", "图 1.png", null, true),
  kbEntry("plans/2026.md", "2026 计划"),
];

const FILES: Record<string, Omit<KbFile, "entry">> = {
  "wiki/index.md": {
    frontmatter: {},
    body: "# 知识库首页\n\n- 概念：[[三层能力]]\n- 来源：[[wiki/sources/邵艾伦对谈|对谈摘要]]\n- 不存在：[[没有这页]]\n",
    outLinks: [],
    backlinks: [],
  },
  "wiki/concepts/三层能力.md": {
    frontmatter: { title: "三层能力", type: "concept", by: "server-agent", reviewed: false, tags: ["能力", "成长"] },
    body:
      "# 三层能力\n\n能力分三层，详见 [[邵艾伦对谈#第二部分]]。\n\n" +
      "| 层 | 说明 |\n| --- | --- |\n| 一 | 技能 |\n| 二 | 判断 |\n\n![[图 1.png]]\n\n- [x] 读完原文\n- [ ] 写总结\n",
    outLinks: [],
    backlinks: [kbEntry("wiki/index.md", "知识库首页")],
  },
  "wiki/sources/邵艾伦对谈.md": {
    frontmatter: { type: "source", by: "server-agent", reviewed: true },
    body: "# 邵艾伦对谈\n\n## 第一部分\n\n开场。\n\n## 第二部分\n\n关于能力的讨论。回到 [[三层能力]]。\n",
    outLinks: [],
    backlinks: [kbEntry("wiki/concepts/三层能力.md", "三层能力", "concept"), kbEntry("wiki/index.md", "知识库首页")],
  },
};

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function job(partial: Partial<KbJob> & Pick<KbJob, "id" | "title" | "status">): KbJob {
  return {
    rawPath: `raw/inbox/2026-10-27-${partial.id}.md`,
    changedPaths: [],
    commit: null,
    error: null,
    machineName: "web",
    clientId: null,
    createdAt: T0,
    updatedAt: T0,
    finishedAt: null,
    ...partial,
  };
}

const conv = (id: string, title: string, status: "active" | "ended" = "active"): ChatConversation => ({
  id,
  title,
  status,
  noteId: status === "ended" ? "note-old" : null,
  machineName: "android",
  createdAt: T0,
  updatedAt: T0,
});

const summary = ({ messages: _m, ...c }: ChatConversationDetail): ChatConversation => c;

const OLD_CONV: ChatConversationDetail = {
  ...conv("conv-old", "上周复盘", "ended"),
  messages: [
    {
      id: "m-old-1",
      conversationId: "conv-old",
      role: "user",
      blocks: [{ type: "text", text: "帮我复盘上周" }],
      provider: null,
      clientId: null,
      createdAt: T0,
    },
  ],
};

// ---------- mock 接口 ----------

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

type ToolCall = Extract<ChatMessage["blocks"][number], { type: "tool_call" }>;
const toolCall = (
  call: { id: string; name: string; input: Record<string, unknown> },
  status: ToolCall["status"],
  output: string | null = null,
): ToolCall => ({ type: "tool_call", ...call, status, output });

class Mock {
  kbOff = false;
  chatOff = false;
  head = "a1b2c3d4e5f6";
  lastSyncAt: string | null = T0;
  jobs: KbJob[] = [job({ id: "job-failed", title: "旧文章", status: "failed", error: "git push 被拒：远端有新提交" })];
  ticks = new Map<string, number>();
  inboxCalls: { contentType: string; clientId: string | null; digest: unknown; hasFile: boolean; text: string | null }[] = [];
  failNextInbox = true;
  retried: string[] = [];
  chatCalls: { message: string; clientId?: string; conversationId?: string }[] = [];
  confirmCalls: unknown[] = [];
  convs = new Map<string, ChatConversationDetail>([[OLD_CONV.id, OLD_CONV]]);
  unexpected: string[] = [];
  private sseNo = 0;

  async handle(route: Route, req: Request) {
    const url = new URL(req.url());
    const path = url.pathname;
    const m = req.method();
    const key = `${m} ${path}`;

    if (key === "GET /api/me") {
      return json(route, {
        machine: { id: "m-web", name: "web", kind: "web", lastSeenAt: T0, createdAt: T0 },
        today: "2026-10-27",
        timeZone: "Asia/Shanghai",
        dayStartHour: 0,
      });
    }
    if (path.startsWith("/api/kb/") && this.kbOff) return json(route, { error: "知识库未配置（VAULT_DIR 为空）" }, 503);
    if (key === "GET /api/kb/tree") return json(route, this.tree());
    if (key === "POST /api/kb/sync") {
      this.head = "f00dfeed1234";
      this.lastSyncAt = now();
      return json(route, this.tree());
    }
    if (key === "GET /api/kb/file") {
      const p = url.searchParams.get("path") ?? "";
      if (!/\.md$/.test(p)) return json(route, { error: "只能读 .md" }, 400);
      const entry = ENTRIES.find((e) => e.path === p);
      const f = FILES[p];
      if (!entry) return json(route, { error: "找不到该文件" }, 404);
      return json(route, { entry, ...(f ?? { frontmatter: {}, body: `# ${entry.title}\n\n（空）`, outLinks: [], backlinks: [] }) });
    }
    if (key === "GET /api/kb/asset") return route.fulfill({ status: 200, contentType: "image/png", body: PNG_1PX });
    if (key === "GET /api/kb/search") {
      const q = url.searchParams.get("q") ?? "";
      const hits = ENTRIES.filter((e) => !e.isAsset && (e.title.includes(q) || FILES[e.path]?.body.includes(q))).map((entry) => ({
        entry,
        snippet: `……关于[[[${q}]]]的讨论，以及更多[[[${q}]]]……`,
      }));
      return json(route, hits);
    }
    if (key === "POST /api/kb/inbox") return this.inbox(route, req);
    if (key === "GET /api/kb/jobs") return json(route, this.pollJobs());
    const retry = path.match(/^\/api\/kb\/jobs\/([^/]+)\/retry$/);
    if (m === "POST" && retry) {
      const j = this.jobs.find((x) => x.id === retry[1]);
      if (!j || j.status !== "failed") return json(route, { error: "只能重试失败的任务" }, 409);
      this.retried.push(j.id);
      Object.assign(j, { status: "queued", error: null, updatedAt: now() });
      this.ticks.set(j.id, 0);
      return json(route, j);
    }

    if (path.startsWith("/api/chat") && this.chatOff && m === "POST" && (path === "/api/chat" || path === "/api/chat/confirm")) {
      return json(route, { error: "没有配置对话模型（LLM_AGENT_CHAT）" }, 503);
    }
    if (key === "POST /api/chat") return this.chat(route, req);
    if (key === "POST /api/chat/confirm") return this.confirm(route, req);
    if (key === "GET /api/chat/conversations") {
      const list = [...this.convs.values()].map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return json(route, list);
    }
    const detail = path.match(/^\/api\/chat\/conversations\/([^/]+)$/);
    if (m === "GET" && detail) {
      const c = this.convs.get(decodeURIComponent(detail[1]!));
      return c ? json(route, c) : json(route, { error: "找不到该对话" }, 404);
    }
    const end = path.match(/^\/api\/chat\/conversations\/([^/]+)\/end$/);
    if (m === "POST" && end) {
      const c = this.convs.get(decodeURIComponent(end[1]!));
      if (!c) return json(route, { error: "找不到该对话" }, 404);
      Object.assign(c, { status: "ended", noteId: "note-new", updatedAt: now() });
      return json(route, summary(c));
    }
    if (key === "GET /api/notes") return json(route, []);

    this.unexpected.push(key);
    return json(route, { error: `e2e 没有 mock：${key}` }, 404);
  }

  tree(): KbTree {
    return { entries: ENTRIES, head: this.head, lastSyncAt: this.lastSyncAt, syncError: null };
  }

  async inbox(route: Route, req: Request) {
    const ct = (await req.headerValue("content-type")) ?? "";
    let fields: Record<string, unknown>;
    let hasFile = false;
    if (ct.startsWith("multipart/form-data")) {
      const form = await new Response(req.postDataBuffer() ?? new Uint8Array(), { headers: { "content-type": ct } }).formData();
      fields = Object.fromEntries([...form.entries()].filter(([k]) => k !== "file"));
      const f = form.get("file");
      hasFile = f instanceof File && f.size > 0;
    } else {
      fields = req.postDataJSON() as Record<string, unknown>;
    }
    const clientId = (fields.clientId as string | undefined) ?? null;
    this.inboxCalls.push({ contentType: ct.split(";")[0]!, clientId, digest: fields.digest, hasFile, text: (fields.text as string) ?? null });
    if (this.failNextInbox) {
      this.failNextInbox = false;
      return json(route, { error: "服务器出错（模拟）" }, 500);
    }
    const dup = this.jobs.find((j) => j.clientId && j.clientId === clientId);
    if (dup) return json(route, dup, 200);
    const id = `job-${this.jobs.length + 1}`;
    const digest = fields.digest !== false && fields.digest !== "false";
    const title = (fields.title as string) || (fields.text as string)?.slice(0, 10) || "图片";
    const j = job({ id, title, status: digest ? "queued" : "done", clientId, createdAt: now(), updatedAt: now() });
    if (!digest) j.finishedAt = now();
    this.jobs.unshift(j);
    this.ticks.set(id, 0);
    return json(route, j, 201);
  }

  /** 每被轮询一次往前走一步：queued → running → done（done 时生成一页新 wiki） */
  pollJobs(): KbJob[] {
    for (const j of this.jobs) {
      if (j.status !== "queued" && j.status !== "running") continue;
      const t = (this.ticks.get(j.id) ?? 0) + 1;
      this.ticks.set(j.id, t);
      if (t === 1) j.status = "running";
      if (t >= 2) {
        const p = `wiki/sources/${j.id}.md`;
        Object.assign(j, { status: "done", changedPaths: [p, "wiki/index.md"], commit: "c0ffee1", finishedAt: now(), updatedAt: now() });
        if (!ENTRIES.some((e) => e.path === p)) {
          ENTRIES.push(kbEntry(p, `摘要：${j.title}`, "source"));
          FILES[p] = {
            frontmatter: { by: "server-agent", reviewed: false },
            body: `# 摘要：${j.title}\n\n服务器 agent 写的摘要。见 [[三层能力]]。`,
            outLinks: [],
            backlinks: [],
          };
        }
      }
    }
    return this.jobs;
  }

  /** 把事件交给静态服务器按节奏流式发出 */
  private stream(route: Route, events: TimedEvent[]) {
    const token = `sse-${++this.sseNo}`;
    sseStore.set(token, events);
    // 页面本来就由 BASE_URL 托管，放行后请求落到上面的静态服务器，由它真流式地发
    return route.continue({ headers: { ...route.request().headers(), "x-e2e-sse": token } });
  }

  async chat(route: Route, req: Request) {
    const body = req.postDataJSON() as { message: string; clientId?: string; conversationId?: string };
    this.chatCalls.push(body);
    if (body.message.includes("冲突")) return json(route, { error: "对话正在回复中" }, 409);

    const isNew = !body.conversationId;
    const cid = body.conversationId ?? "conv-new";
    const c: ChatConversationDetail = this.convs.get(cid) ?? { ...conv(cid, body.message.slice(0, 30)), createdAt: now(), messages: [] };
    this.convs.set(cid, c);
    const userMsg: ChatMessage = {
      id: `u-${c.messages.length + 1}`,
      conversationId: cid,
      role: "user",
      blocks: [{ type: "text", text: body.message }],
      provider: null,
      clientId: body.clientId ?? null,
      createdAt: now(),
    };
    const aid = `a-${c.messages.length + 2}`;
    const call = { id: "call-1", name: "create_goal", input: { title: "每天读书 30 分钟", importance: true } };
    const assistant: ChatMessage = {
      id: aid,
      conversationId: cid,
      role: "assistant",
      blocks: [{ type: "text", text: "好的，我先看看你的目标。建议新建一个目标：" }, toolCall(call, "awaiting_confirm")],
      provider: "claude",
      clientId: null,
      createdAt: now(),
    };
    c.messages.push(userMsg, assistant);
    c.updatedAt = now();

    const events: TimedEvent[] = [
      ...(isNew ? [{ event: { type: "conversation", conversation: summary(c) } as ChatStreamEvent, delay: 50 }] : []),
      { event: { type: "user_message", message: userMsg }, delay: 50 },
      { event: { type: "assistant_start", messageId: aid }, delay: 50 },
      { event: { type: "text_delta", messageId: aid, text: "好的，" }, delay: 100 },
      // 这里停顿一会儿，脚本检查「回复中」时已显示部分文字
      { event: { type: "text_delta", messageId: aid, text: "我先看看你的目标。" }, delay: 1200 },
      { event: { type: "text_delta", messageId: aid, text: "建议新建一个目标：" }, delay: 100 },
      { event: { type: "tool_call", messageId: aid, call: toolCall(call, "awaiting_confirm") }, delay: 100 },
      { event: { type: "assistant_end", message: assistant }, delay: 50 },
      { event: { type: "awaiting_confirm", messageId: aid, callIds: [call.id] }, delay: 50 },
    ];
    return this.stream(route, events);
  }

  async confirm(route: Route, req: Request) {
    const body = req.postDataJSON() as { conversationId: string; messageId: string; decisions: { callId: string; approve: boolean }[] };
    this.confirmCalls.push(body);
    const c = this.convs.get(body.conversationId);
    const msg = c?.messages.find((x) => x.id === body.messageId);
    if (!c || !msg) return json(route, { error: "找不到该消息" }, 404);
    const call = msg.blocks.find((b) => b.type === "tool_call")!;
    if (call.type !== "tool_call") throw new Error("unreachable");
    const approved = body.decisions.find((d) => d.callId === call.id)?.approve;
    const base = { id: call.id, name: call.name, input: call.input };
    const final = approved ? toolCall(base, "done", "已创建目标「每天读书 30 分钟」（id g-1）") : { ...toolCall(base, "running"), status: "rejected" as const };
    const tail = approved ? "目标建好了，放在「重要不紧急」。" : "好，不建了。";
    msg.blocks = [msg.blocks[0]!, final, { type: "text", text: tail }];
    c.updatedAt = now();
    return this.stream(route, [
      ...(approved ? [{ event: { type: "tool_update", messageId: msg.id, call: toolCall(base, "running") } as ChatStreamEvent, delay: 50 }] : []),
      { event: { type: "tool_update", messageId: msg.id, call: final }, delay: 300 },
      { event: { type: "text_delta", messageId: msg.id, text: tail }, delay: 100 },
      { event: { type: "assistant_end", message: msg }, delay: 50 },
      { event: { type: "done" }, delay: 50 },
    ]);
  }
}

// ---------- 流程 ----------

async function nav(page: Page, label: string) {
  const bar = page.getByRole("navigation", { name: "主导航" });
  const more = bar.getByRole("button", { name: "更多" });
  await more.waitFor();
  const link = bar.getByRole("link", { name: label, exact: true });
  if (!(await link.isVisible())) await more.click();
  await link.click();
}

/** 页面里没有出现横向滚动条（390px 下表格、长路径不撑破页面） */
async function noHorizontalScroll(page: Page, where: string) {
  const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert(sw <= cw + 1, `${where}：页面出现横向滚动（${sw} > ${cw}）`);
}

async function waitUntil(page: Page, pred: () => boolean, what: string, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error(`断言失败：${what}`);
    await page.waitForTimeout(100);
  }
}

async function kbFlow(page: Page, mock: Mock) {
  step("知识库：/kb 跳到 wiki/index.md，底栏有知识库入口");
  // 从别的页面经底栏进入 /kb（今日页要的接口没 mock，所以从投喂页出发）
  await page.goto(`${BASE_URL}/inbox`);
  await page.getByRole("heading", { level: 1, name: "投喂" }).waitFor();
  await nav(page, "知识库");
  await page.waitForURL((u) => decodeURIComponent(u.pathname) === "/kb/wiki/index.md");
  await page.getByRole("heading", { level: 1, name: "知识库首页" }).waitFor();
  const sync = page.getByTestId("kb-sync");
  await sync.getByText("a1b2c3d").waitFor();
  // 找不到的链接显示成删除线
  await page.locator("article del", { hasText: "没有这页" }).waitFor();
  await shot(page, "kb-index");

  step("知识库：手机宽度下目录是抽屉，展开文件夹打开页面");
  assert(!(await page.getByRole("navigation", { name: "知识库目录" }).isVisible()), "手机宽度下侧栏目录应隐藏");
  await page.getByRole("button", { name: "目录" }).click();
  const drawer = page.getByRole("dialog", { name: "目录" });
  await drawer.waitFor();
  const tree = drawer.getByRole("navigation", { name: "知识库目录" });
  // wiki 默认展开，raw 折叠；子文件夹折叠
  assert(await tree.getByRole("button", { name: /整理稿 wiki/ }).getAttribute("aria-expanded") === "true", "wiki 应默认展开");
  const rawBtn = tree.getByRole("button", { name: /原稿 raw/ });
  assert((await rawBtn.getAttribute("aria-expanded")) === "false", "raw 应默认折叠");
  await rawBtn.click();
  await tree.getByRole("button", { name: /inbox/ }).waitFor();
  const concepts = tree.getByRole("button", { name: /concepts/ });
  await concepts.click();
  await shot(page, "kb-drawer");
  await tree.getByRole("link", { name: "三层能力" }).click();
  await drawer.waitFor({ state: "detached" });
  await page.getByRole("heading", { level: 1, name: "三层能力" }).waitFor();

  step("知识库：frontmatter 标签、表格、嵌入图片、任务列表、反链");
  const fm = page.getByTestId("kb-frontmatter");
  await fm.getByText("reviewed: false").waitFor();
  await fm.getByText("by: server-agent").waitFor();
  await fm.getByText("tags: 能力、成长").waitFor();
  await page.locator("article table").getByText("判断").waitFor();
  const img = page.locator("article img[alt='图 1.png']");
  await img.waitFor();
  const src = await img.getAttribute("src");
  assert(src === `/api/kb/asset?path=${encodeURIComponent("raw/assets/图 1.png")}`, `嵌入图片地址不对：${src}`);
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLImageElement>("article img");
    return !!el && el.complete && el.naturalWidth > 0;
  });
  assert((await page.locator("article input[type=checkbox]").count()) === 2, "GFM 任务列表应渲染成两个复选框");
  await page.getByTestId("kb-backlinks").getByRole("link", { name: "知识库首页" }).waitFor();
  await noHorizontalScroll(page, "三层能力页");
  await shot(page, "kb-concept");

  step("知识库：点 [[双链#标题]] 客户端跳转，不刷新页面");
  await page.evaluate(() => ((window as unknown as { __e2eMarker: number }).__e2eMarker = 42));
  await page.locator("article").getByRole("link", { name: "邵艾伦对谈#第二部分" }).click();
  await page.getByRole("heading", { level: 1, name: "邵艾伦对谈" }).waitFor();
  const marker = await page.evaluate(() => (window as unknown as { __e2eMarker?: number }).__e2eMarker);
  assert(marker === 42, "点 wikilink 应走客户端路由，不应整页刷新");
  assert(decodeURIComponent(new URL(page.url()).hash) === "#第二部分", `应带上标题锚点，实际 ${page.url()}`);
  await page.getByTestId("kb-backlinks").getByRole("link", { name: "三层能力" }).waitFor();
  // 反链也能跳回去
  await page.getByTestId("kb-backlinks").getByRole("link", { name: "三层能力" }).click();
  await page.getByRole("heading", { level: 1, name: "三层能力" }).waitFor();

  step("知识库：搜索，命中词高亮");
  await page.getByRole("searchbox", { name: "搜索知识库" }).fill("能力");
  const results = page.getByTestId("kb-search-results");
  await results.waitFor();
  await results.locator("mark", { hasText: "能力" }).first().waitFor();
  assert((await results.locator("mark").count()) >= 2, "片段里的 [[[ ]]] 应渲染成 <mark>");
  assert(!(await results.textContent())?.includes("[[["), "片段里不应留下 [[[ 标记");
  await shot(page, "kb-search");
  await results.getByRole("link", { name: /邵艾伦对谈/ }).click();
  await page.getByRole("heading", { level: 1, name: "邵艾伦对谈" }).waitFor();
  assert((await page.getByRole("searchbox", { name: "搜索知识库" }).inputValue()) === "", "选中结果后应清空搜索");

  step("知识库：同步，显示新的版本号");
  await sync.getByRole("button", { name: /同步/ }).click();
  await sync.getByText("f00dfee").waitFor();

  step("知识库：直接打开不存在的页面");
  await page.goto(`${BASE_URL}/kb/wiki/nope.md`);
  await page.getByRole("heading", { level: 1, name: "找不到页面" }).waitFor();
  assert(mock.unexpected.length === 0, `出现了没 mock 的请求：${mock.unexpected.join(", ")}`);
}

async function inboxFlow(page: Page, mock: Mock) {
  step("投喂：「更多」菜单里进入，已有一个失败任务");
  await nav(page, "投喂");
  await page.getByRole("heading", { level: 1, name: "投喂" }).waitFor();
  const jobs = page.getByTestId("kb-jobs");
  const failed = jobs.getByTestId("kb-job").filter({ hasText: "旧文章" });
  await failed.getByText("git push 被拒").waitFor();

  step("投喂：只填文字提交；第一次服务器出错，重试沿用同一个 clientId");
  const form = page.getByRole("form", { name: "投喂" });
  const digest = form.getByRole("checkbox", { name: /立即消化/ });
  assert(await digest.isChecked(), "「立即消化」应默认勾选");
  await form.getByRole("button", { name: "投喂" }).click();
  await form.getByRole("alert").getByText("至少给一个").waitFor();
  const TEXT = "今天读到一篇关于三层能力的文章，记一下要点";
  await form.getByRole("textbox", { name: /^文字/ }).fill(TEXT);
  await form.getByRole("button", { name: "投喂" }).click();
  await form.getByRole("alert").getByText("模拟").waitFor();
  await form.getByRole("button", { name: "重试" }).click();
  const fresh = jobs.getByTestId("kb-job").filter({ hasText: TEXT.slice(0, 10) });
  await fresh.waitFor();
  assert((await form.getByRole("textbox", { name: /^文字/ }).inputValue()) === "", "提交成功后应清空表单");
  const [first, second] = mock.inboxCalls;
  assert(first && second && first.clientId && first.clientId === second.clientId, `重试应沿用 clientId：${JSON.stringify(mock.inboxCalls)}`);
  assert(first.contentType === "application/json" && first.digest === true, `无文件时应发 JSON 且 digest=true：${JSON.stringify(first)}`);

  step("投喂：每 3 秒轮询，排队 → 消化中 → 已完成，链接到改动的页面");
  await fresh.getByText("已完成").waitFor({ timeout: 15_000 });
  await shot(page, "inbox-done");
  await fresh.getByRole("link", { name: "wiki/sources/job-2.md" }).click();
  await page.getByRole("heading", { level: 1, name: /^摘要：/ }).waitFor();
  await page.getByTestId("kb-frontmatter").getByText("reviewed: false").waitFor();

  step("投喂：带图片、不勾立即消化 → multipart，新的 clientId");
  await nav(page, "投喂");
  await form.getByRole("textbox", { name: /^标题/ }).fill("白板照片");
  await form.getByLabel(/^文件/).setInputFiles({ name: "whiteboard.png", mimeType: "image/png", buffer: PNG_1PX });
  await digest.uncheck();
  await form.getByRole("button", { name: "投喂" }).click();
  await jobs.getByTestId("kb-job").filter({ hasText: "白板照片" }).getByText("已完成").waitFor();
  const third = mock.inboxCalls[2];
  assert(third?.contentType === "multipart/form-data" && third.hasFile, `带文件时应发 multipart：${JSON.stringify(third)}`);
  assert(third.digest === "false", `multipart 里 digest 应为 "false"：${JSON.stringify(third)}`);
  assert(third.clientId && third.clientId !== first.clientId, "新的一次投喂应换 clientId");

  step("投喂：失败任务点重试");
  await failed.getByRole("button", { name: "重试「旧文章」" }).click();
  await failed.getByText("已完成").waitFor({ timeout: 15_000 });
  assert(mock.retried.includes("job-failed"), "应调用 /api/kb/jobs/:id/retry");
  await noHorizontalScroll(page, "投喂页");
  await shot(page, "inbox");
}

async function chatFlow(page: Page, mock: Mock) {
  step("对话：列表里有旧对话，发一条新消息，流式显示");
  await nav(page, "对话");
  await page.getByRole("heading", { level: 1, name: "对话" }).waitFor();
  await page.getByTestId("chat-list").getByRole("link", { name: /上周复盘/ }).waitFor();
  const composer = page.getByRole("form", { name: "发送消息" });
  const box = composer.getByRole("textbox", { name: "消息" });
  await box.fill("帮我定个读书目标");
  await composer.getByRole("button", { name: "发送" }).click();

  const thread = page.getByTestId("chat-thread");
  await thread.getByTestId("chat-user").getByText("帮我定个读书目标").waitFor();
  // 第一段文字已经到了、第二段还没到：说明是边收边显示，而且跳到 /chat/:id 时组件没重新挂载
  await thread.getByText("好的，").waitFor();
  await page.waitForURL(/\/chat\/conv-new$/);
  assert(!(await thread.getByText("我先看看你的目标").isVisible()), "第二段文字不该这么早出现（不是流式？）");
  await composer.getByRole("button", { name: "回复中…" }).waitFor();
  await shot(page, "chat-streaming");

  step("对话：awaiting_confirm 卡片，点同意 → /api/chat/confirm");
  const card = thread.getByTestId("tool-call").filter({ hasText: "create_goal" });
  await card.getByText("等你确认").waitFor();
  await card.getByText("每天读书 30 分钟").waitFor();
  await composer.getByText(/1 个操作等你同意或拒绝/).waitFor();
  assert(await composer.getByRole("button", { name: "发送" }).isDisabled(), "有待确认操作时不能发新消息");
  assert(mock.chatCalls[0]?.conversationId === undefined && !!mock.chatCalls[0]?.clientId, "新对话不带 conversationId、带 clientId");
  await page.getByRole("heading", { level: 1, name: "帮我定个读书目标" }).waitFor();
  await shot(page, "chat-confirm");
  await card.getByRole("button", { name: "同意：新建目标" }).click();
  await thread.getByText("目标建好了").waitFor();
  await card.getByText("完成").waitFor();
  const conf = mock.confirmCalls[0] as { conversationId: string; messageId: string; decisions: unknown[] } | undefined;
  assert(
    conf?.conversationId === "conv-new" && conf.messageId === "a-2" && JSON.stringify(conf.decisions) === JSON.stringify([{ callId: "call-1", approve: true }]),
    `confirm 请求体不对：${JSON.stringify(conf)}`,
  );
  // 卡片收起后点开能看到输出
  await card.locator("summary").click();
  await card.getByText("已创建目标「每天读书 30 分钟」").waitFor();
  await composer.getByRole("button", { name: "发送" }).waitFor();
  await noHorizontalScroll(page, "对话页");
  await shot(page, "chat-confirmed");

  step("对话：409（正在回复）给出提示，文字放回输入框，重发沿用 clientId");
  await box.fill("制造冲突");
  await composer.getByRole("button", { name: "发送" }).click();
  await page.getByRole("alert").getByText(/还在处理上一条消息/).waitFor();
  assert((await box.inputValue()) === "制造冲突", "失败后文字应放回输入框");
  await composer.getByRole("button", { name: "发送" }).click();
  await page.getByRole("alert").getByText(/还在处理上一条消息/).waitFor();
  const conflicts = () => mock.chatCalls.filter((c) => c.message === "制造冲突");
  await waitUntil(page, () => conflicts().length === 2, "应发两次");
  assert(conflicts()[0]!.clientId === conflicts()[1]!.clientId, "原样重发应沿用 clientId");
  assert(mock.chatCalls.at(-1)?.conversationId === "conv-new", "后续消息应带 conversationId");

  step("对话：没配置模型（503）");
  mock.chatOff = true;
  await box.fill("还在吗");
  await composer.getByRole("button", { name: "发送" }).click();
  await page.getByRole("alert").getByText(/还没有配置对话模型/).waitFor();
  mock.chatOff = false;
  await box.fill("");

  step("对话：结束对话");
  await page.getByRole("button", { name: "结束对话" }).click();
  await page.getByText("这段对话已结束").waitFor();
  await page.getByRole("link", { name: "Agent 动态" }).waitFor();
  assert((await page.getByRole("form", { name: "发送消息" }).count()) === 0, "结束后不再显示输入框");
  await shot(page, "chat-ended");

  step("对话：从列表打开旧对话，返回列表");
  await page.getByRole("link", { name: "← 全部对话" }).click();
  await page.getByTestId("chat-list").getByRole("link", { name: /上周复盘/ }).click();
  await page.waitForURL(/\/chat\/conv-old$/);
  await page.getByTestId("chat-thread").getByText("帮我复盘上周").waitFor();
}

async function unavailableFlow(page: Page, mock: Mock) {
  step("知识库未配置（503）：知识库和投喂页给出提示");
  mock.kbOff = true;
  await page.goto(`${BASE_URL}/kb`);
  await page.getByTestId("kb-unavailable").getByRole("heading", { name: "知识库未配置" }).waitFor();
  await nav(page, "投喂");
  await page.getByTestId("kb-unavailable").waitFor();
  await shot(page, "kb-unavailable");
  mock.kbOff = false;
}

async function navFlow(page: Page) {
  step("底栏：390px 下 6 格不挤，「更多」可以用 Esc 关闭");
  const bar = page.getByRole("navigation", { name: "主导航" });
  for (const label of ["今日", "目标", "日记", "对话", "知识库"]) {
    const b = await bar.getByRole("link", { name: label, exact: true }).boundingBox();
    assert(b && b.width >= 60 && b.height >= 48, `「${label}」触控区域太小：${JSON.stringify(b)}`);
  }
  const more = bar.getByRole("button", { name: "更多" });
  await more.click();
  assert((await more.getAttribute("aria-expanded")) === "true", "「更多」应展开");
  for (const label of ["决策", "投喂", "动态", "设置"]) await bar.getByRole("link", { name: label, exact: true }).waitFor();
  await shot(page, "nav-more");
  await page.keyboard.press("Escape");
  await bar.getByRole("link", { name: "设置", exact: true }).waitFor({ state: "detached" });
  assert(await more.evaluate((el) => el === document.activeElement), "Esc 关闭后焦点应回到「更多」");
}

async function main() {
  const browser = await chromium.launch({ channel: "msedge", headless: HEADLESS });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    colorScheme: "light",
    serviceWorkers: "block",
  });
  const mock = new Mock();
  await context.route("**/api/**", (route, req) => mock.handle(route, req));
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const consoleErrors: string[] = [];
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });

  try {
    // 今日页要的接口这里没 mock，直接从知识库进
    await page.goto(`${BASE_URL}/kb`);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    await navFlow(page);
    await kbFlow(page, mock);
    await inboxFlow(page, mock);
    await chatFlow(page, mock);
    await unavailableFlow(page, mock);

    assert(mock.unexpected.length === 0, `出现了没 mock 的请求：${mock.unexpected.join(", ")}`);
    // 故意触发的 4xx/5xx（重试、409、503、404）浏览器会记一条资源加载错误，不算
    const realErrors = consoleErrors.filter((e) => !/status of (40\d|50\d)/.test(e));
    assert(realErrors.length === 0, `页面控制台错误：\n  ${realErrors.join("\n  ")}`);
    console.log(`\n全部通过。截图：${shotDir}`);
  } catch (err) {
    await shot(page, "failure").catch(() => {});
    console.error(`\n失败：${err instanceof Error ? err.message : err}`);
    console.error(`截图：${shotDir}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.stop(true);
  }
}

await main();
