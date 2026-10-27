// 对话路由：SSE、工具循环、确认、隐私、去重、结束写笔记。模型用 FakeLlm 的流式剧本。
import { describe, expect, test } from "bun:test";
import type { ChatStreamEvent } from "@life/shared";
import { schema } from "../src/db/index.ts";
import { sweepIdleConversations } from "../src/services/agent-chat.ts";
import { FALLBACK_RULES } from "../src/services/agent-prompt.ts";
import { rotateToken } from "../src/services/machines.ts";
import { FakeKb, FakeLlm, provider, seedCumulative, setup, sse } from "./helpers.ts";

const types = (evs: ChatStreamEvent[]) => evs.map((e) => e.type);
const of = <T extends ChatStreamEvent["type"]>(evs: ChatStreamEvent[], type: T) =>
  evs.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type);
const toolNames = (llm: FakeLlm, i = 0) => (llm.streams[i]!.tools ?? []).map((t) => t.name);

async function env(opts: { kb?: FakeKb; now?: () => Date } = {}) {
  const llm = new FakeLlm();
  const t = setup({ llm, providers: [provider("chat")], kb: opts.kb, now: opts.now });
  const cookie = await t.login();
  const chat = (body: unknown) => sse(t, "/api/chat", body, { cookie });
  const confirm = (body: unknown) => sse(t, "/api/chat/confirm", body, { cookie });
  return { t, llm, cookie, chat, confirm };
}

describe("POST /api/chat", () => {
  test("没有模型：503", async () => {
    const t = setup();
    const cookie = await t.login();
    const r = await sse(t, "/api/chat", { message: "hi" }, { cookie });
    expect(r.status).toBe(503);
  });

  test("纯文本回复：SSE 格式、事件顺序、落库；system prompt 含运行环境、规则和总览", async () => {
    const { t, llm, chat } = await env();
    await t.web("PUT", "/api/docs/profile", { content: "我是一个程序员-PROFILE" });
    llm.script.push([FakeLlm.text("你好，"), FakeLlm.text("今天想做什么？")]);
    const r = await chat({ message: "你好呀，这是一条超过三十个字的消息，用来测试标题截断是否正确工作的", clientId: "c1" });

    expect(r.status).toBe(200);
    expect(r.contentType).toContain("text/event-stream");
    // 每个事件一行 data: <JSON>，空行分隔
    for (const chunk of r.raw.trim().split("\n\n")) expect(chunk).toMatch(/^data: \{.*\}$/);
    expect(types(r.events)).toEqual(["conversation", "user_message", "assistant_start", "text_delta", "text_delta", "assistant_end", "done"]);

    const conv = of(r.events, "conversation")[0]!.conversation;
    expect(conv.title).toBe(Array.from("你好呀，这是一条超过三十个字的消息，用来测试标题截断是否正确工作的").slice(0, 30).join(""));
    expect(conv.machineName).toBe("web");
    const end = of(r.events, "assistant_end")[0]!.message;
    expect(end.blocks).toEqual([{ type: "text", text: "你好，今天想做什么？" }]);
    expect(end.provider).toBe("chat");

    const detail = (await t.web("GET", `/api/chat/conversations/${conv.id}`)).json;
    expect(detail.messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(detail.messages[0].clientId).toBe("c1");
    expect(detail.messages[1].blocks).toEqual(end.blocks);
    const list = (await t.web("GET", "/api/chat/conversations")).json;
    expect(list.map((c: any) => c.id)).toEqual([conv.id]);

    const sys = llm.streams[0]!.system;
    expect(sys).toContain("服务器端 agent");
    expect(sys).toContain("回复要短");
    expect(sys).toContain(FALLBACK_RULES.split("\n")[0]!); // 没有知识库：用简版规则
    expect(sys).toContain("我是一个程序员-PROFILE"); // get_overview 经进程内 MCP 拿到
    expect(sys).toContain("今天是 ");
    // 没有知识库就没有 kb 工具，MCP 工具都在
    expect(toolNames(llm)).toContain("get_overview");
    expect(toolNames(llm)).toContain("add_log");
    expect(toolNames(llm).some((n) => n.startsWith("kb_"))).toBe(false);
  });

  test("clientId 已处理过：只回 conversation + done，不再跑模型", async () => {
    const { llm, chat } = await env();
    const first = await chat({ message: "hi", clientId: "dup-1" });
    const again = await chat({ message: "hi", clientId: "dup-1" });
    expect(types(again.events)).toEqual(["conversation", "done"]);
    expect(of(again.events, "conversation")[0]!.conversation.id).toBe(of(first.events, "conversation")[0]!.conversation.id);
    expect(llm.streams).toHaveLength(1);
  });

  test("工具循环：add_log 经进程内 MCP 写入（来源 server-agent），结果喂回模型，继续对话带上历史", async () => {
    const { t, llm, chat } = await env();
    const { sub } = await seedCumulative(t, 100);
    llm.script.push(
      [FakeLlm.text("我记一下。"), FakeLlm.call("add_log", { content: "读了 10 页", goalId: sub.id, amount: 10 }, "c_log")],
      (req) => {
        // 第二次调用能看到工具结果
        const last = req.messages[req.messages.length - 1]!;
        expect(last.content[0]).toMatchObject({ type: "tool_result", callId: "c_log" });
        return [FakeLlm.text("记好了。")];
      },
    );
    const r = await chat({ message: "今天读了 10 页书" });
    expect(types(r.events)).toEqual([
      "conversation", "user_message", "assistant_start", "text_delta", "tool_call", "tool_update", "text_delta", "assistant_end", "done",
    ]);
    expect(of(r.events, "tool_call")[0]!.call).toMatchObject({ id: "c_log", name: "add_log", status: "running", output: null });
    const upd = of(r.events, "tool_update")[0]!.call;
    expect(upd.status).toBe("done");
    expect(upd.output).toContain("已记录");

    const logs = (await t.web("GET", "/api/logs")).json;
    expect(logs[0]).toMatchObject({ content: "读了 10 页", goalId: sub.id, amount: 10, machineName: "server-agent" });
    expect((await t.web("GET", `/api/goals/${sub.id}`)).json.goal.currentValue).toBe(10);

    const blocks = of(r.events, "assistant_end")[0]!.message.blocks;
    expect(blocks.map((b) => b.type)).toEqual(["text", "tool_call", "text"]);

    // 第二条消息：历史里有上一轮的工具调用和结果
    const convId = of(r.events, "conversation")[0]!.conversation.id;
    llm.script.push([FakeLlm.text("不客气")]);
    await chat({ conversationId: convId, message: "谢谢" });
    const msgs = llm.streams[2]!.messages;
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(msgs[1]!.content.map((c) => c.type)).toEqual(["text", "tool_call"]);
    expect(msgs[2]!.content[0]).toMatchObject({ type: "tool_result", callId: "c_log" });
    expect(msgs[4]!.content).toEqual([{ type: "text", text: "谢谢" }]);
  });

  test("工具出错作为文本回给模型，不中断", async () => {
    const { llm, chat } = await env();
    llm.script.push([FakeLlm.call("get_goal", { id: "nope" }, "g1")], [FakeLlm.call("no_such_tool", {}, "g2")], [FakeLlm.text("找不到")]);
    const r = await chat({ message: "看看目标" });
    const upd = of(r.events, "tool_update").map((e) => e.call);
    expect(upd.map((c) => c.status)).toEqual(["error", "error"]);
    expect(upd[0]!.output).toContain("出错");
    expect(upd[1]!.output).toContain("没有工具 no_such_tool");
    expect(types(r.events).at(-1)).toBe("done");
    expect(llm.streams[1]!.messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", isError: true });
  });

  test("每轮最多 20 次工具调用，之后让模型收尾", async () => {
    const { llm, chat } = await env();
    for (let i = 0; i < 25; i++) llm.script.push([FakeLlm.call("list_goals", {}, `l${i}`)]);
    const r = await chat({ message: "疯狂查目标" });
    const done = of(r.events, "tool_update").filter((e) => e.call.status === "done");
    expect(done).toHaveLength(20);
    // 第 21 次调模型时告诉它到上限，它还调工具就停
    expect(llm.streams).toHaveLength(21);
    const last = of(r.events, "tool_call").at(-1)!.call;
    expect(last.status).toBe("error");
    expect(last.output).toContain("上限");
    expect(types(r.events).at(-1)).toBe("done");
  });

  test("模型出错：保存已有内容，发 assistant_end 和 error，不发 done；对话随后可继续", async () => {
    const { t, llm, chat } = await env();
    llm.script.push(() => {
      throw new Error("HTTP 529: overloaded");
    });
    const r = await chat({ message: "hi" });
    expect(types(r.events).slice(-2)).toEqual(["assistant_end", "error"]);
    expect(of(r.events, "error")[0]!.error).toContain("overloaded");
    const convId = of(r.events, "conversation")[0]!.conversation.id;
    const again = await chat({ conversationId: convId, message: "再试" });
    expect(types(again.events).at(-1)).toBe("done");
    expect((await t.web("GET", `/api/chat/conversations/${convId}`)).json.messages).toHaveLength(4);
  });

  test("同一对话正在回复时再发：409", async () => {
    const { llm, chat, t, cookie } = await env();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    llm.script.push([FakeLlm.text("1")], async () => {
      await gate;
      return [FakeLlm.text("慢")];
    });
    const convId = of((await chat({ message: "a" })).events, "conversation")[0]!.conversation.id;
    const slow = t.app.request("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ conversationId: convId, message: "b" }),
    });
    const res = await slow; // 响应头先回来，这一轮还在后台跑
    await Bun.sleep(10);
    const busy = await chat({ conversationId: convId, message: "c" });
    expect(busy.status).toBe(409);
    open();
    expect(await res.text()).toContain('"type":"done"');
    await t.idle();
    expect((await chat({ conversationId: convId, message: "d" })).status).toBe(200);
  });

  test("手机用 bearer token；server-agent 自己不能调用", async () => {
    const { t } = await env();
    const phone = t.newMachine("android");
    const r = await sse(t, "/api/chat", { message: "手机上来的" }, { token: phone });
    expect(of(r.events, "conversation")[0]!.conversation.machineName).toBe("android");
    const agentToken = rotateToken(t.db, "server-agent").token;
    expect((await sse(t, "/api/chat", { message: "x" }, { token: agentToken })).status).toBe(403);
  });
});

describe("日记隐私", () => {
  test("journalToLlm=false：没有日记工具，总览里不带日记；打开后才有", async () => {
    const { t, llm, chat } = await env();
    await t.web("POST", "/api/journal", { mood: 3, content: "日记里的秘密-QW77" });
    await chat({ message: "hi" });
    expect(toolNames(llm, 0)).not.toContain("list_journal");
    expect(toolNames(llm, 0)).not.toContain("add_journal");
    expect(llm.streams[0]!.system).not.toContain("QW77");
    expect(llm.streams[0]!.system).toContain("日记给服务器模型");

    // 模型硬调也不行
    llm.script.push([FakeLlm.call("list_journal", {}, "j1")], [FakeLlm.text("ok")]);
    const r = await chat({ message: "看日记" });
    expect(of(r.events, "tool_update")[0]!.call).toMatchObject({ status: "error" });
    expect(of(r.events, "tool_update")[0]!.call.output).not.toContain("QW77");

    await t.web("PATCH", "/api/settings", { journalToLlm: true });
    await chat({ message: "hi again" });
    const last = llm.streams.length - 1;
    expect(toolNames(llm, last)).toContain("list_journal");
    expect(llm.streams[last]!.system).toContain("QW77");
  });
});

describe("确认", () => {
  async function pending() {
    const e = await env();
    e.llm.script.push([FakeLlm.text("要建一个目标，请确认。"), FakeLlm.call("create_goal", { title: "学吉他", important: true }, "cg1")]);
    const r = await e.chat({ message: "帮我建个学吉他的目标" });
    const convId = of(r.events, "conversation")[0]!.conversation.id;
    const messageId = of(r.events, "assistant_start")[0]!.messageId;
    return { ...e, r, convId, messageId };
  }

  test("结构性改动先暂停：awaiting_confirm 落库，不执行", async () => {
    const { t, r, messageId } = await pending();
    expect(types(r.events)).toEqual([
      "conversation", "user_message", "assistant_start", "text_delta", "tool_call", "assistant_end", "awaiting_confirm", "done",
    ]);
    expect(of(r.events, "tool_call")[0]!.call.status).toBe("awaiting_confirm");
    expect(of(r.events, "awaiting_confirm")[0]).toEqual({ type: "awaiting_confirm", messageId, callIds: ["cg1"] });
    expect((await t.web("GET", "/api/goals")).json).toHaveLength(0);
  });

  test("同意：执行并继续这一轮；重复确认 409", async () => {
    const { t, llm, confirm, convId, messageId } = await pending();
    llm.script.push((req) => {
      expect(req.messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", callId: "cg1", isError: false });
      return [FakeLlm.text("建好了。")];
    });
    const r = await confirm({ conversationId: convId, messageId, decisions: [{ callId: "cg1", approve: true }] });
    expect(types(r.events)).toEqual(["conversation", "assistant_start", "tool_update", "tool_update", "text_delta", "assistant_end", "done"]);
    expect(of(r.events, "assistant_start")[0]!.messageId).toBe(messageId);
    expect(of(r.events, "tool_update").map((e) => e.call.status)).toEqual(["running", "done"]);
    const goals = (await t.web("GET", "/api/goals")).json;
    expect(goals.map((g: any) => g.title)).toEqual(["学吉他"]);
    const blocks = of(r.events, "assistant_end")[0]!.message.blocks;
    expect(blocks.map((b) => b.type)).toEqual(["text", "tool_call", "text"]);

    const again = await confirm({ conversationId: convId, messageId, decisions: [{ callId: "cg1", approve: true }] });
    expect(again.status).toBe(409);
  });

  test("拒绝：状态 rejected，输出「用户拒绝」，模型看到后继续", async () => {
    const { t, llm, confirm, convId, messageId } = await pending();
    llm.script.push([FakeLlm.text("好，不建了。")]);
    const r = await confirm({ conversationId: convId, messageId, decisions: [{ callId: "cg1", approve: false }] });
    const upd = of(r.events, "tool_update")[0]!.call;
    expect(upd).toMatchObject({ status: "rejected", output: "用户拒绝" });
    expect(llm.streams.at(-1)!.messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", output: "用户拒绝", isError: true });
    expect((await t.web("GET", "/api/goals")).json).toHaveLength(0);
    const detail = (await t.web("GET", `/api/chat/conversations/${convId}`)).json;
    expect(detail.messages[1].blocks[1]).toMatchObject({ status: "rejected", output: "用户拒绝" });
  });

  test("没确认就发新消息：之前的调用算拒绝", async () => {
    const { t, llm, chat, convId } = await pending();
    llm.script.push([FakeLlm.text("好")]);
    const r = await chat({ conversationId: convId, message: "算了，先不建" });
    expect(of(r.events, "tool_update")[0]!.call).toMatchObject({ id: "cg1", status: "rejected" });
    expect((await t.web("GET", "/api/goals")).json).toHaveLength(0);
  });

  test("callId 不在这条消息里：400；对话不存在：404", async () => {
    const { confirm, convId, messageId } = await pending();
    expect((await confirm({ conversationId: convId, messageId, decisions: [{ callId: "zzz", approve: true }] })).status).toBe(400);
    expect((await confirm({ conversationId: "nope", messageId, decisions: [{ callId: "cg1", approve: true }] })).status).toBe(404);
  });

  test("adjust_progress 改状态要确认，加量不用", async () => {
    const { t, llm, chat } = await env();
    const { sub } = await seedCumulative(t, 100);
    llm.script.push(
      [
        FakeLlm.call("adjust_progress", { goalId: sub.id, field: "currentValue", delta: 5, reason: "补记" }, "a1"),
        FakeLlm.call("adjust_progress", { goalId: sub.id, field: "status", value: "paused", reason: "暂停" }, "a2"),
      ],
    );
    const r = await chat({ message: "加 5 页，然后暂停" });
    expect(of(r.events, "awaiting_confirm")[0]!.callIds).toEqual(["a2"]);
    expect((await t.web("GET", `/api/goals/${sub.id}`)).json.goal).toMatchObject({ currentValue: 5, status: "active" });
  });
});

describe("知识库工具", () => {
  const vault = () =>
    new FakeKb({
      "AGENTS.md": "# 人生 agent 规则-VAULT\n## 服务器端 agent\n手机上回复要短。",
      "wiki/index.md": "# 索引\n- [[三层能力]]-INDEX",
      "wiki/concepts/三层能力.md": "---\ntype: concept\n---\n# 三层能力\n正文",
      "plans/2027.md": "# 计划",
    });

  test("prompt 用 vault 的 AGENTS.md 和 index.md；kb 工具可用，写入走单独事务", async () => {
    const kb = vault();
    const { llm, chat } = await env({ kb });
    llm.script.push(
      [FakeLlm.call("kb_read", { path: "wiki/concepts/三层能力.md" }, "r1")],
      [FakeLlm.call("kb_write", { path: "wiki/concepts/新概念.md", content: "# 新概念\n见 [[三层能力]]" }, "w1")],
      [FakeLlm.text("写好了")],
    );
    const r = await chat({ message: "整理一个新概念" });
    const sys = llm.streams[0]!.system;
    expect(sys).toContain("人生 agent 规则-VAULT");
    expect(sys).toContain("-INDEX");
    expect(sys).not.toContain(FALLBACK_RULES.split("\n")[0]!);
    expect(toolNames(llm)).toEqual(expect.arrayContaining(["kb_list", "kb_search", "kb_read", "kb_write", "kb_append"]));
    expect(toolNames(llm)).not.toContain("kb_move");

    const upd = of(r.events, "tool_update").map((e) => e.call);
    expect(upd[0]!.output).toContain("frontmatter：");
    expect(upd[0]!.output).toContain("正文");
    expect(upd[1]!.status).toBe("done");
    expect(kb.transactions).toEqual([{ message: "chat | 整理一个新概念: wiki/concepts/新概念.md", touched: ["wiki/concepts/新概念.md"] }]);
    expect(kb.files.get("wiki/concepts/新概念.md")).toBe("---\nby: server-agent\nreviewed: false\n---\n\n# 新概念\n见 [[三层能力]]");
  });

  test("写权限错误作为工具文本回给模型", async () => {
    const kb = vault();
    const { llm, chat } = await env({ kb });
    llm.script.push([FakeLlm.call("kb_write", { path: "plans/2027.md", content: "改掉" }, "w1")], [FakeLlm.text("没权限")]);
    const r = await chat({ message: "改计划" });
    const upd = of(r.events, "tool_update")[0]!.call;
    expect(upd.status).toBe("error");
    expect(upd.output).toContain("没有权限");
    expect(llm.streams[1]!.messages.at(-1)!.content[0]).toMatchObject({ type: "tool_result", isError: true });
    expect(kb.files.get("plans/2027.md")).toBe("# 计划");
    expect(types(r.events).at(-1)).toBe("done");
  });
});

describe("结束对话", () => {
  test("结束：总结写成 agent 笔记（server-agent），状态 ended；重复结束不再写", async () => {
    const { t, llm, chat } = await env();
    const { sub } = await seedCumulative(t);
    llm.respond = () => JSON.stringify({ title: "手机对话：读书", summary: "- 记了读书 10 页", goalIds: [sub.id, "not-a-goal"] });
    llm.script.push([FakeLlm.text("好的")]);
    const convId = of((await chat({ message: "读书的事" })).events, "conversation")[0]!.conversation.id;

    const r = await t.web("POST", `/api/chat/conversations/${convId}/end`);
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("ended");
    expect(r.json.noteId).toBeTruthy();
    expect(llm.prompts[0]!.user).toContain("读书的事");

    const notes = (await t.web("GET", "/api/notes")).json;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ id: r.json.noteId, title: "手机对话：读书", machineName: "server-agent", goalIds: [sub.id] });

    const again = await t.web("POST", `/api/chat/conversations/${convId}/end`);
    expect(again.json.noteId).toBe(r.json.noteId);
    expect(llm.prompts).toHaveLength(1);
  });

  test("30 分钟没消息的对话被清扫结束", async () => {
    let now = new Date("2026-10-27T10:00:00Z");
    const { t, llm, chat } = await env({ now: () => now });
    llm.respond = () => JSON.stringify({ title: "t", summary: "s" });
    const a = of((await chat({ message: "早的" })).events, "conversation")[0]!.conversation.id;
    now = new Date("2026-10-27T10:20:00Z");
    const b = of((await chat({ message: "晚的" })).events, "conversation")[0]!.conversation.id;
    now = new Date("2026-10-27T10:35:00Z");
    expect(await sweepIdleConversations(t.ctx)).toBe(1);
    expect((await t.web("GET", `/api/chat/conversations/${a}`)).json.status).toBe("ended");
    expect((await t.web("GET", `/api/chat/conversations/${b}`)).json.status).toBe("active");
    expect(t.db.select().from(schema.agentNotes).all()).toHaveLength(1);
  });
});
