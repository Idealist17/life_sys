import { describe, expect, test } from "bun:test";
import { seedCumulative, setup } from "./helpers.ts";

describe("clientId 去重", () => {
  test("同一 clientId 返回已有记录（200）", async () => {
    const t = setup();
    await t.login();
    const agent = t.agent(t.newMachine("pc"));
    const decision = (await agent("POST", "/api/decisions", { title: "换工作？" })).json;
    const cases: Array<[string, Record<string, unknown>]> = [
      ["/api/logs", { content: "跑步 5 公里" }],
      ["/api/journal", { mood: 7, content: "还行" }],
      ["/api/decisions", { title: "要不要搬家" }],
      ["/api/notes", { title: "对话要点", summary: "聊了目标" }],
      [`/api/decisions/${decision.id}/opinions`, { sourceType: "agent", sourceName: "claude", content: { text: "建议先观望" } }],
    ];
    for (const [path, body] of cases) {
      const a = await agent("POST", path, { ...body, clientId: `cid-${path}` });
      const b = await agent("POST", path, { ...body, clientId: `cid-${path}` });
      expect(a.status).toBe(201);
      expect(b.status).toBe(200);
      expect(b.json.id).toBe(a.json.id);
    }
    expect((await agent("GET", "/api/logs")).json.length).toBe(1);
  });
});

describe("进度事件", () => {
  test("累积型记录 → currentValue 增加并写事件 → 撤销恢复；重复撤销 409", async () => {
    const t = setup();
    await t.login();
    const { parent, sub } = await seedCumulative(t);
    const log = await t.web("POST", "/api/logs", { goalId: sub.id, content: "读了 30 页", amount: 30 });
    expect(log.status).toBe(201);

    let detail = (await t.web("GET", `/api/goals/${sub.id}`)).json;
    expect(detail.goal.currentValue).toBe(30);
    expect(detail.goal.progress).toBeCloseTo(0.3);
    expect(detail.parent.id).toBe(parent.id);
    expect(detail.events).toHaveLength(1);
    const ev = detail.events[0];
    expect(ev).toMatchObject({ field: "currentValue", before: 0, after: 30, source: "user", machineName: "web", logEntryId: log.json.id });
    expect(ev.reason).toContain("读了 30 页");

    // 期间手动加 5，撤销记录事件时不应把这 5 覆盖掉
    const adj = await t.web("POST", `/api/goals/${sub.id}/adjust`, { field: "currentValue", delta: 5, reason: "补记" });
    expect(adj.status).toBe(200);
    expect(adj.json.goal.currentValue).toBe(35);

    const rev = await t.web("POST", `/api/progress-events/${ev.id}/revert`);
    expect(rev.status).toBe(200);
    expect(rev.json.goal.currentValue).toBe(5);
    expect(rev.json.event.revertedAt).not.toBeNull();
    expect((await t.web("POST", `/api/progress-events/${ev.id}/revert`)).status).toBe(409);

    // 大目标的事件列表包含子目标的
    const parentEvents = (await t.web("GET", `/api/goals/${parent.id}/progress-events`)).json;
    expect(parentEvents).toHaveLength(2);
  });

  test("删除记录撤销它带来的进度；PATCH 数量按差值调整", async () => {
    const t = setup();
    await t.login();
    const { sub } = await seedCumulative(t);
    const a = (await t.web("POST", "/api/logs", { goalId: sub.id, content: "a", amount: 10 })).json;
    const b = (await t.web("POST", "/api/logs", { goalId: sub.id, content: "b", amount: 20 })).json;
    const cur = async () => (await t.web("GET", `/api/goals/${sub.id}`)).json.goal.currentValue;
    expect(await cur()).toBe(30);

    expect((await t.web("PATCH", `/api/logs/${a.id}`, { amount: 15 })).status).toBe(200);
    expect(await cur()).toBe(35);
    // 只改内容不动进度
    await t.web("PATCH", `/api/logs/${a.id}`, { content: "a2" });
    expect(await cur()).toBe(35);

    expect((await t.web("DELETE", `/api/logs/${b.id}`)).status).toBe(200);
    expect(await cur()).toBe(15);

    // 把记录挪到别的目标：旧目标撤销，新目标生效
    const other = (await t.web("POST", "/api/goals", { parentId: sub.parentId, title: "写笔记", kind: "cumulative", targetValue: 10 })).json;
    await t.web("PATCH", `/api/logs/${a.id}`, { goalId: other.id, amount: 2 });
    expect(await cur()).toBe(0);
    expect((await t.web("GET", `/api/goals/${other.id}`)).json.goal.currentValue).toBe(2);
  });

  test("一次性目标：记录即完成，删除记录恢复状态", async () => {
    const t = setup();
    await t.login();
    const p = (await t.web("POST", "/api/goals", { title: "搬家" })).json;
    const s = (await t.web("POST", "/api/goals", { parentId: p.id, title: "找房", kind: "one_time" })).json;
    const log = (await t.web("POST", "/api/logs", { goalId: s.id, content: "签了合同" })).json;
    let g = (await t.web("GET", `/api/goals/${s.id}`)).json.goal;
    expect(g.status).toBe("done");
    expect(g.progress).toBe(1);
    await t.web("DELETE", `/api/logs/${log.id}`);
    g = (await t.web("GET", `/api/goals/${s.id}`)).json.goal;
    expect(g.status).toBe("active");
  });

  test("PATCH 目标的进度字段写事件；最多两层；删大目标连带子目标", async () => {
    const t = setup();
    await t.login();
    const { parent, sub } = await seedCumulative(t);
    const patched = await t.web("PATCH", `/api/goals/${sub.id}`, { currentValue: 50, weight: 2, title: "读 100 页" });
    expect(patched.status).toBe(200);
    expect(patched.json).toMatchObject({ currentValue: 50, weight: 2, title: "读 100 页", progress: 0.5, quadrant: "Q2" });
    const events = (await t.web("GET", `/api/goals/${sub.id}/progress-events`)).json;
    expect(events.map((e: any) => e.field).sort()).toEqual(["currentValue", "weight"]);
    expect(events.every((e: any) => e.reason === "手动修改")).toBe(true);

    const deep = await t.web("POST", "/api/goals", { parentId: sub.id, title: "三层", kind: "one_time" });
    expect(deep.status).toBe(400);
    expect((await t.web("POST", "/api/goals", { parentId: "missing", title: "x", kind: "one_time" })).status).toBe(400);

    expect((await t.web("DELETE", `/api/goals/${parent.id}`)).status).toBe(200);
    expect((await t.web("GET", `/api/goals/${sub.id}`)).status).toBe(404);
    expect((await t.web("GET", "/api/goals")).json).toEqual([]);
  });

  test("adjust 校验：value/delta 二选一，delta 只用于 currentValue", async () => {
    const t = setup();
    await t.login();
    const { sub } = await seedCumulative(t);
    expect((await t.web("POST", `/api/goals/${sub.id}/adjust`, { field: "weight", delta: 1, reason: "x" })).status).toBe(400);
    expect((await t.web("POST", `/api/goals/${sub.id}/adjust`, { field: "currentValue", value: 1, delta: 1, reason: "x" })).status).toBe(400);
    expect((await t.web("POST", `/api/goals/${sub.id}/adjust`, { field: "status", value: 3, reason: "x" })).status).toBe(400);
    const ok = await t.web("POST", `/api/goals/${sub.id}/adjust`, { field: "status", value: "paused", reason: "先放放" });
    expect(ok.json.event).toMatchObject({ field: "status", before: "active", after: "paused", reason: "先放放" });
    const rev = await t.web("POST", `/api/progress-events/${ok.json.event.id}/revert`);
    expect(rev.json.goal.status).toBe("active");
  });
});

describe("习惯型", () => {
  test("GET /api/goals 按记录算出习惯进度和连续天数", async () => {
    // 北京时间 2026-10-26 12:00
    const t = setup({ now: () => new Date("2026-10-26T04:00:00Z") });
    await t.login();
    const p = (await t.web("POST", "/api/goals", { title: "健康", important: true, urgent: true })).json;
    const h = (
      await t.web("POST", "/api/goals", { parentId: p.id, title: "跑步", kind: "habit", targetCount: 1, period: "day", startDate: "2026-10-20" })
    ).json;
    for (const date of ["2026-10-21", "2026-10-22", "2026-10-24", "2026-10-25"]) {
      await t.web("POST", "/api/logs", { goalId: h.id, content: "跑了", date });
    }
    let tree = (await t.web("GET", "/api/goals")).json;
    let child = tree[0].children[0];
    expect(child.habit).toMatchObject({ achieved: 4, expected: 6, streak: 2, currentPeriodDone: false, adherence: 4 / 6 });
    // 没有结束日，父目标也没有截止日期：遵守率不计入，进度为 0，父目标退回手动进度
    expect(child.progress).toBe(0);
    expect(child.quadrant).toBe("Q1");
    expect(tree[0].progress).toBe(0);

    // 默认 startDate 为今天
    const h2 = (await t.web("POST", "/api/goals", { parentId: p.id, title: "冥想", kind: "habit", targetCount: 1, period: "day" })).json;
    expect(h2.startDate).toBe("2026-10-26");

    await t.web("POST", "/api/logs", { goalId: h.id, content: "今天也跑了" });
    tree = (await t.web("GET", "/api/goals")).json;
    child = tree[0].children.find((c: any) => c.id === h.id);
    expect(child.habit).toMatchObject({ achieved: 5, expected: 7, streak: 3, currentPeriodDone: true, adherence: 5 / 7 });
    expect(child.progress).toBe(0);
    // 习惯型不写进度事件
    expect((await t.web("GET", `/api/goals/${h.id}/progress-events`)).json).toEqual([]);
  });
});
