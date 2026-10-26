// 健康检查、登录、机器、设置、模型状态、总览、导出。
import { Hono } from "hono";
import { desc, eq, inArray } from "drizzle-orm";
import {
  createMachineInput,
  dailyTasks,
  loginInput,
  settingsInput,
  type CreateMachineResult,
  type ExportData,
  type Me,
  type Overview,
  type ProviderStatus,
} from "@life/shared";
import { createSession, destroySession, clientIp, LoginLimiter, passwordMatches, requireWeb } from "../auth.ts";
import { type AppEnv, type AuthInfo, type Ctx, nowIso, todayOf } from "../context.ts";
import { schema } from "../db/index.ts";
import { HttpError, parseInput, readJson } from "../http.ts";
import { analyzerOf } from "../services/analysis.ts";
import { journalDigest } from "../services/consult.ts";
import { loadTree } from "../services/goals.ts";
import { createMachine, listMachines, revokeMachine } from "../services/machines.ts";
import { machineNames, toDecision, toLog, toMachine, toNote } from "../services/mappers.ts";
import { getSettings, updateSettings } from "../services/settings.ts";
import { getDoc } from "./notes.ts";

export function systemRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const limiter = new LoginLimiter(() => ctx.now().getTime());

  const me = (auth: AuthInfo): Me => ({
    machine: toMachine(auth.machine),
    today: todayOf(ctx),
    timeZone: ctx.config.timeZone,
    dayStartHour: ctx.config.dayStartHour,
  });

  r.get("/health", (c) => c.json({ ok: true }));

  r.post("/auth/login", async (c) => {
    const ip = clientIp(c);
    if (limiter.blocked(ip)) throw new HttpError(429, "登录失败次数过多，请 10 分钟后再试");
    const input = parseInput(loginInput, await readJson(c));
    if (!passwordMatches(input.password, ctx.config.password)) {
      limiter.fail(ip);
      throw new HttpError(401, "密码错误");
    }
    limiter.reset(ip);
    createSession(ctx, c);
    return c.json({ ok: true });
  });

  r.post("/auth/logout", (c) => {
    destroySession(ctx, c);
    return c.json({ ok: true });
  });

  r.get("/me", (c) => c.json(me(c.get("auth"))));

  r.get("/machines", (c) => c.json(listMachines(ctx.db).map(toMachine)));

  r.post("/machines", async (c) => {
    requireWeb(c);
    const input = parseInput(createMachineInput, await readJson(c));
    const { machine, token } = createMachine(ctx.db, input.name, ctx.now());
    const result: CreateMachineResult = { machine: toMachine(machine), token };
    return c.json(result, 201);
  });

  r.delete("/machines/:id", (c) => {
    requireWeb(c);
    revokeMachine(ctx.db, { id: c.req.param("id") }, ctx.now());
    return c.json({ ok: true });
  });

  r.get("/settings", (c) => c.json(getSettings(ctx.db)));

  r.patch("/settings", async (c) => {
    // 隐私开关只允许用户本人在网页上改
    requireWeb(c);
    const input = parseInput(settingsInput, await readJson(c));
    return c.json(updateSettings(ctx.db, input, nowIso(ctx)));
  });

  r.get("/providers", (c) => {
    const analyzer = analyzerOf(ctx);
    const list: ProviderStatus[] = ctx.config.providers.map((p) => ({
      name: p.name,
      type: p.type,
      model: p.model,
      baseUrl: p.baseUrl || (p.type === "anthropic" ? "https://api.anthropic.com" : ""),
      isAnalyzer: p.name === analyzer?.name,
    }));
    return c.json(list);
  });

  r.get("/overview", (c) => {
    const today = todayOf(ctx);
    const names = machineNames(ctx.db);
    const tree = loadTree(ctx.db, today);
    const L = schema.logEntries;
    const todayLogs = ctx.db.select().from(L).where(eq(L.date, today)).orderBy(desc(L.createdAt)).all();
    const unanalyzed = ctx.db
      .select({ id: L.id })
      .from(L)
      .where(inArray(L.analysisStatus, ["pending", "failed"]))
      .all().length;
    const D = schema.decisions;
    const N = schema.agentNotes;
    const overview: Overview = {
      me: me(c.get("auth")),
      docs: { profile: getDoc(ctx.db, "profile"), principles: getDoc(ctx.db, "principles") },
      // 总览只放进行中和暂停的大目标
      goals: tree.filter((g) => g.status === "active" || g.status === "paused"),
      todayTasks: dailyTasks(tree, today),
      todayLogs: todayLogs.map((l) => toLog(l, names)),
      journal7d: journalDigest(ctx, 7),
      openDecisions: ctx.db.select().from(D).where(eq(D.status, "open")).orderBy(desc(D.createdAt)).all().map((d) => toDecision(d, names)),
      recentNotes: ctx.db.select().from(N).orderBy(desc(N.createdAt)).limit(10).all().map((n) => toNote(n, names)),
      unanalyzedLogs: unanalyzed,
    };
    return c.json(overview);
  });

  r.get("/export", (c) => {
    const db = ctx.db;
    const data: ExportData = {
      exportedAt: nowIso(ctx),
      version: 1,
      machines: db.select().from(schema.machines).all().map(({ tokenHash: _t, ...m }) => m),
      goals: db.select().from(schema.goals).all(),
      logEntries: db.select().from(schema.logEntries).all(),
      progressEvents: db.select().from(schema.progressEvents).all(),
      journalEntries: db.select().from(schema.journalEntries).all(),
      decisions: db.select().from(schema.decisions).all(),
      decisionOpinions: db.select().from(schema.decisionOpinions).all(),
      agentNotes: db.select().from(schema.agentNotes).all(),
      docs: db.select().from(schema.docs).all(),
      settings: getSettings(db),
    };
    const day = todayOf(ctx);
    c.header("content-disposition", `attachment; filename="life-export-${day}.json"`);
    return c.json(data);
  });

  return r;
}
