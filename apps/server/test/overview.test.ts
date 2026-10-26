import { expect, test } from "bun:test";
import { seedCumulative, setup } from "./helpers.ts";

test("overview 结构", async () => {
  const t = setup({ now: () => new Date("2026-10-26T04:00:00Z") });
  await t.login();
  const agent = t.agent(t.newMachine("laptop"));
  const { parent } = await seedCumulative(t);
  const dropped = (await t.web("POST", "/api/goals", { title: "放弃的", status: "dropped" })).json;
  await t.web("POST", "/api/goals", { parentId: parent.id, title: "今天交稿", kind: "one_time", plannedDate: "2026-10-26" });
  await t.web("POST", "/api/goals", { parentId: parent.id, title: "每天读", kind: "habit", targetCount: 1, period: "day" });
  await t.web("POST", "/api/logs", { content: "今天的记录" });
  await t.web("POST", "/api/logs", { content: "昨天的记录", date: "2026-10-25" });
  await t.web("POST", "/api/journal", { mood: 6, energy: 5, content: "x".repeat(200), tags: ["平静"] });
  await t.web("POST", "/api/journal", { mood: 4, content: "很久以前", date: "2026-10-01" });
  await t.web("POST", "/api/decisions", { title: "未决" });
  const decided = (await t.web("POST", "/api/decisions", { title: "已决" })).json;
  const patched = await t.web("PATCH", `/api/decisions/${decided.id}`, { status: "decided", chosen: "A" });
  expect(patched.json.decidedAt).not.toBeNull();
  await agent("POST", "/api/notes", { title: "笔记", summary: "聊了读书计划", goalIds: [parent.id], refs: [{ path: "notes/x.md" }] });
  await t.web("PUT", "/api/docs/principles", { content: "原则" });

  const o = (await t.web("GET", "/api/overview")).json;
  expect(Object.keys(o).sort()).toEqual(
    ["docs", "goals", "journal7d", "me", "openDecisions", "recentNotes", "todayLogs", "todayTasks", "unanalyzedLogs"].sort(),
  );
  expect(o.me.today).toBe("2026-10-26");
  expect(o.docs.profile).toEqual({ key: "profile", content: "", updatedAt: null, machineName: null });
  expect(o.docs.principles).toMatchObject({ content: "原则", machineName: "web" });
  expect(o.goals.map((g: any) => g.id)).toEqual([parent.id]);
  expect(o.goals.map((g: any) => g.id)).not.toContain(dropped.id);
  expect(o.goals[0].children).toHaveLength(3);
  expect(o.todayTasks.map((x: any) => x.title).sort()).toEqual(["今天交稿", "每天读"]);
  expect(o.todayLogs.map((l: any) => l.content)).toEqual(["今天的记录"]);
  expect(o.journal7d).toHaveLength(1);
  expect(o.journal7d[0]).toEqual({ date: "2026-10-26", mood: 6, energy: 5, tags: ["平静"], excerpt: "x".repeat(80) });
  expect(o.openDecisions.map((d: any) => d.title)).toEqual(["未决"]);
  expect(o.recentNotes[0]).toMatchObject({ machineName: "laptop", refs: [{ machine: "laptop", path: "notes/x.md" }] });
  expect(o.unanalyzedLogs).toBe(0);

  // 笔记搜索
  expect((await t.web("GET", "/api/notes?q=读书")).json).toHaveLength(1);
  expect((await t.web("GET", "/api/notes?q=100%")).json).toHaveLength(0);
  expect((await t.web("GET", "/api/notes?machine=web")).json).toHaveLength(0);
  expect((await t.web("GET", `/api/notes?goalId=${parent.id}`)).json).toHaveLength(1);
});

test("export 包含全部表但不含 token 哈希和会话", async () => {
  const t = setup();
  await t.login();
  t.newMachine("pc");
  await seedCumulative(t);
  const r = await t.web("GET", "/api/export");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-disposition")).toContain("attachment");
  expect(r.json.version).toBe(1);
  expect(r.json.goals).toHaveLength(2);
  for (const k of ["machines", "logEntries", "progressEvents", "journalEntries", "decisions", "decisionOpinions", "agentNotes", "docs", "settings"]) {
    expect(r.json).toHaveProperty(k);
  }
  expect(r.json.sessions).toBeUndefined();
  expect(JSON.stringify(r.json)).not.toContain("tokenHash");
});
