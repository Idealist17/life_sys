import { describe, expect, test } from "bun:test";
import { extractJson } from "../src/services/llm.ts";
import { FakeLlm, provider, seedCumulative, setup } from "./helpers.ts";

const SECRET = "日记里的秘密-ZX81";

const analysisJson = (o: Record<string, unknown>) =>
  JSON.stringify({ matchedGoalId: null, suggestedAmount: null, summary: "摘要", tags: ["标签"], ...o });

describe("粗分析", () => {
  test("没有 provider：analysisStatus=skipped，不调用模型", async () => {
    const llm = new FakeLlm();
    const t = setup({ llm });
    await t.login();
    const log = await t.web("POST", "/api/logs", { content: "随便记一条" });
    expect(log.json.analysisStatus).toBe("skipped");
    await t.idle();
    expect(llm.prompts).toHaveLength(0);
  });

  test("自动调整累积型：不超过目标的 20%，source=server_llm，可撤销", async () => {
    let target = "";
    const llm = new FakeLlm(() => "```json\n" + analysisJson({ matchedGoalId: target, suggestedAmount: 50, summary: "读书 50 页" }) + "\n```");
    const t = setup({ llm, providers: [provider("cheap")] });
    await t.login();
    const { sub } = await seedCumulative(t, 100);
    target = sub.id;

    const log = await t.web("POST", "/api/logs", { content: "今天读了 50 页书" });
    expect(log.json.analysisStatus).toBe("pending");
    await t.idle();

    const logs = (await t.web("GET", "/api/logs")).json;
    expect(logs[0]).toMatchObject({ analysisStatus: "done", goalId: sub.id, amount: 20 });
    expect(logs[0].analysis).toMatchObject({ matchedGoalId: sub.id, suggestedAmount: 50, summary: "读书 50 页", model: "model-cheap" });

    const detail = (await t.web("GET", `/api/goals/${sub.id}`)).json;
    expect(detail.goal.currentValue).toBe(20);
    const ev = detail.events[0];
    expect(ev).toMatchObject({ source: "server_llm", before: 0, after: 20, logEntryId: log.json.id, machineId: null });

    const rev = await t.web("POST", `/api/progress-events/${ev.id}/revert`);
    expect(rev.json.goal.currentValue).toBe(0);

    // prompt 里有目标信息
    expect(llm.prompts[0]!.user).toContain(sub.id);
    expect(llm.prompts[0]!.user).toContain("今天读了 50 页书");
  });

  test("用户已关联目标时只写摘要/标签，不再自动加量", async () => {
    let other = "";
    const llm = new FakeLlm(() => analysisJson({ matchedGoalId: other, suggestedAmount: 10 }));
    const t = setup({ llm, providers: [provider("cheap")] });
    await t.login();
    const { sub } = await seedCumulative(t, 100);
    other = (await t.web("POST", "/api/goals", { parentId: sub.parentId, title: "别的", kind: "cumulative", targetValue: 100 })).json.id;
    await t.web("POST", "/api/logs", { goalId: sub.id, content: "读了 5 页", amount: 5 });
    await t.idle();
    const log = (await t.web("GET", "/api/logs")).json[0];
    expect(log).toMatchObject({ goalId: sub.id, amount: 5, analysisStatus: "done" });
    expect(log.analysis).toMatchObject({ matchedGoalId: sub.id, suggestedAmount: null });
    expect((await t.web("GET", `/api/goals/${other}`)).json.goal.currentValue).toBe(0);
    expect((await t.web("GET", `/api/goals/${sub.id}`)).json.goal.currentValue).toBe(5);
  });

  test("匹配到习惯型只存建议；模型输出不合格 → failed；analyze:false 不调用", async () => {
    let habit = "";
    let reply = "";
    const llm = new FakeLlm(() => reply);
    const t = setup({ llm, providers: [provider("cheap")] });
    await t.login();
    const p = (await t.web("POST", "/api/goals", { title: "健康" })).json;
    habit = (await t.web("POST", "/api/goals", { parentId: p.id, title: "跑步", kind: "habit", targetCount: 1, period: "day" })).json.id;

    reply = analysisJson({ matchedGoalId: habit, suggestedAmount: 1 });
    const a = (await t.web("POST", "/api/logs", { content: "晨跑" })).json;
    await t.idle();
    let row = (await t.web("GET", "/api/logs")).json.find((l: any) => l.id === a.id);
    expect(row.goalId).toBeNull();
    expect(row.analysis.matchedGoalId).toBe(habit);

    // 网页"采纳"：PATCH goalId
    await t.web("PATCH", `/api/logs/${a.id}`, { goalId: habit });
    const tree = (await t.web("GET", "/api/goals")).json;
    expect(tree[0].children[0].habit.currentPeriodDone).toBe(true);

    reply = "完全不是 JSON";
    const b = (await t.web("POST", "/api/logs", { content: "又记一条" })).json;
    await t.idle();
    row = (await t.web("GET", "/api/logs")).json.find((l: any) => l.id === b.id);
    expect(row.analysisStatus).toBe("failed");
    expect(row.analysis.error).toBeTruthy();
    expect((await t.web("GET", "/api/logs?analysisStatus=failed")).json).toHaveLength(1);
    expect((await t.web("GET", "/api/overview")).json.unanalyzedLogs).toBe(1);

    const n = llm.prompts.length;
    const c = (await t.web("POST", "/api/logs", { content: "不要分析", analyze: false })).json;
    await t.idle();
    expect(c.analysisStatus).toBe("skipped");
    expect(llm.prompts.length).toBe(n);
  });
});

describe("多模型咨询", () => {
  const goodConsult = JSON.stringify({ upper: "上", middle: "中", lower: "下", recommendation: "建议", risks: ["风险"] });

  test("每家一条观点，失败的写 content.error；日记默认不进 prompt", async () => {
    const llm = new FakeLlm((p) => {
      if (p.name === "bad") throw new Error("HTTP 500: boom");
      return p.name === "anth" ? `好的：\n${goodConsult}` : analysisJson({});
    });
    const t = setup({ llm, providers: [provider("cheap"), provider("anth"), provider("bad")] });
    await t.login();
    await t.web("PUT", "/api/docs/profile", { content: "程序员，30 岁" });
    await t.web("PUT", "/api/docs/principles", { content: "长期主义" });
    await t.web("POST", "/api/journal", { mood: 3, content: `${SECRET} 今天很低落` });
    const { parent } = await seedCumulative(t);

    // 粗分析也不应读日记
    await t.web("POST", "/api/logs", { content: "看书" });
    await t.idle();

    const d = (await t.web("POST", "/api/decisions", { title: "要不要辞职", context: "压力大", options: [{ title: "辞" }, { title: "不辞" }], goalIds: [parent.id] })).json;
    const res = await t.web("POST", `/api/decisions/${d.id}/consult`, { providers: ["anth", "bad"] });
    expect(res.status).toBe(200);
    expect(res.json).toHaveLength(2);
    const byName = Object.fromEntries(res.json.map((o: any) => [o.sourceName, o]));
    expect(byName.anth.content).toEqual({ upper: "上", middle: "中", lower: "下", recommendation: "建议", risks: ["风险"] });
    expect(byName.anth.sourceType).toBe("model");
    expect(byName.bad.content.error).toContain("boom");

    const consultPrompt = llm.prompts.find((p) => p.provider === "anth")!.user;
    expect(consultPrompt).toContain("程序员，30 岁");
    expect(consultPrompt).toContain("长期主义");
    expect(consultPrompt).toContain("读书");
    expect(consultPrompt).toContain("不辞");

    expect(llm.prompts.length).toBe(3);
    expect(llm.allText()).not.toContain(SECRET);
    expect(llm.allText()).not.toContain("低落");

    const detail = (await t.web("GET", `/api/decisions/${d.id}`)).json;
    expect(detail.opinions).toHaveLength(2);

    // 打开开关后才带日记摘要
    await t.web("PATCH", "/api/settings", { journalToLlm: true });
    llm.prompts = [];
    const all = await t.web("POST", `/api/decisions/${d.id}/consult`);
    expect(all.json).toHaveLength(3);
    expect(llm.prompts.find((p) => p.provider === "anth")!.user).toContain(SECRET);
  });

  test("没有 provider：400；未知 provider：400", async () => {
    const t = setup();
    await t.login();
    const d = (await t.web("POST", "/api/decisions", { title: "x" })).json;
    const r = await t.web("POST", `/api/decisions/${d.id}/consult`);
    expect(r.status).toBe(400);
    expect(r.json.error).toContain("没有配置");

    const t2 = setup({ providers: [provider("a")] });
    await t2.login();
    const d2 = (await t2.web("POST", "/api/decisions", { title: "x" })).json;
    expect((await t2.web("POST", `/api/decisions/${d2.id}/consult`, { providers: ["zzz"] })).status).toBe(400);
  });
});

test("extractJson 去掉围栏和前后文字", () => {
  expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  expect(extractJson('结果如下 {"a":{"b":2}} 完')).toEqual({ a: { b: 2 } });
  expect(() => extractJson("nothing")).toThrow();
});

test("fetchLlm 的请求格式（openai / anthropic）", async () => {
  const seen: Array<{ path: string; headers: Headers; body: any }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push({ path, headers: req.headers, body: await req.json() });
      if (path === "/v1/chat/completions") return Response.json({ choices: [{ message: { content: '{"x":1}' } }] });
      if (path === "/v1/messages") return Response.json({ content: [{ type: "text", text: '{"y":2}' }] });
      return new Response("nope", { status: 500 });
    },
  });
  try {
    const { fetchLlm } = await import("../src/services/llm.ts");
    const base = `http://localhost:${server.port}`;
    const req = { system: "S", user: "U" };
    expect(await fetchLlm.complete({ name: "o", type: "openai", baseUrl: `${base}/v1/`, apiKey: "k1", model: "m1" }, req)).toBe('{"x":1}');
    expect(await fetchLlm.complete({ name: "a", type: "anthropic", baseUrl: base, apiKey: "k2", model: "m2" }, req)).toBe('{"y":2}');
    await expect(fetchLlm.complete({ name: "e", type: "openai", baseUrl: `${base}/bad`, apiKey: "k3", model: "m" }, req)).rejects.toThrow("HTTP 500");

    expect(seen[0]!.headers.get("authorization")).toBe("Bearer k1");
    expect(seen[0]!.body).toMatchObject({ model: "m1", response_format: { type: "json_object" }, messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }] });
    expect(seen[1]!.headers.get("x-api-key")).toBe("k2");
    expect(seen[1]!.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(seen[1]!.body).toMatchObject({ model: "m2", system: "S", messages: [{ role: "user", content: "U" }] });
  } finally {
    server.stop(true);
  }
});
