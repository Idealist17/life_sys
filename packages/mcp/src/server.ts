// MCP 工具定义。所有数据都在服务器上，本机文件由 agent 自己读，从不经过这里。
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  adjustProgressInput,
  analysisStatus,
  dateStr,
  decisionStatus,
  docKey,
  goalStatus,
  habitPeriod,
  progressField,
  subgoalKind,
  type AgentNote,
  type Decision,
  type DecisionDetail,
  type DecisionOpinion,
  type Doc,
  type GoalDetail,
  type GoalNode,
  type GoalView,
  type JournalEntry,
  type LogEntry,
  type Me,
  type Overview,
  type ProgressEvent,
} from "@life/shared";
import { z } from "zod";
import { ApiError, type ApiClient } from "./client.ts";
import type { McpConfig } from "./config.ts";
import {
  formatDecision,
  formatDecisionDetail,
  formatDoc,
  formatEvent,
  formatGoal,
  formatGoalTree,
  formatJournal,
  formatLog,
  formatLogs,
  formatNote,
  formatNotes,
  formatOverview,
  goalTitleMap,
  type Ctx,
} from "./format.ts";

const DOC_TITLES = { profile: "用户自述 profile", principles: "个人原则 principles" } as const;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

export function createMcpServer(api: ApiClient, cfg: Pick<McpConfig, "workspace">): McpServer {
  const server = new McpServer({ name: "life_sys", version: "0.1.0" });

  // 本机身份由 token 决定，第一次用到时向服务器查询
  let mePromise: Promise<Me> | null = null;
  const getMe = () => {
    mePromise ??= api.get<Me>("/api/me").catch((e) => {
      mePromise = null;
      throw e;
    });
    return mePromise;
  };
  const getCtx = async (): Promise<Ctx> => {
    const me = await getMe();
    return { machine: me.machine.name, timeZone: me.timeZone };
  };

  // 统一错误处理：错误以工具错误返回，不让 MCP 进程崩掉
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>, ctx: Ctx) => Promise<string>,
  ) {
    server.registerTool(name, { description, inputSchema: shape }, (async (args: z.infer<z.ZodObject<S>>) => {
      try {
        const ctx = await getCtx();
        return text(await run(args, ctx));
      } catch (e) {
        const msg = e instanceof ApiError
          ? `${e.message}${e.details ? `\n${JSON.stringify(e.details)}` : ""}`
          : (e as Error).message;
        return { ...text(`出错：${msg}`), isError: true };
      }
    }) as never);
  }

  const refsShape = z
    .array(
      z.object({
        path: z.string().describe("工作区相对路径"),
        note: z.string().optional().describe("这个文件和本条记录的关系"),
        workspace: z.string().optional().describe(`工作区名，默认 ${cfg.workspace}`),
      }),
    )
    .optional()
    .describe("引用的本机文件。只存路径，不要把文件内容放进来");

  const withRefs = async (refs: { path: string; note?: string; workspace?: string }[] | undefined) => {
    if (!refs?.length) return undefined;
    const me = await getMe();
    return refs.map((r) => ({ ...r, machine: me.machine.name, workspace: r.workspace ?? cfg.workspace }));
  };

  const clientIdShape = z
    .string()
    .optional()
    .describe("幂等键。重试同一次写入时传相同的值；不传会自动生成");

  // ---------- 总览 ----------

  tool(
    "get_overview",
    "会话开始时先调用。返回用户自述(profile)、个人原则(principles)、目标树和进度、今日任务和记录、近 7 天情绪、未决决策、最近的 agent 笔记。",
    {},
    async () => formatOverview(await api.get<Overview>("/api/overview")),
  );

  // ---------- 目标 ----------

  tool(
    "list_goals",
    "列出目标树（大目标 + 细分目标），带算好的进度、象限、习惯连续天数。",
    { status: goalStatus.optional().describe("只看某个状态，默认全部") },
    async ({ status }) => formatGoalTree(await api.get<GoalNode[]>("/api/goals", { status })),
  );

  tool(
    "get_goal",
    "查看一个目标的详情：子目标、记录时间线、进度变更历史。",
    { id: z.string() },
    async ({ id }, ctx) => {
      const d = await api.get<GoalDetail>(`/api/goals/${encodeURIComponent(id)}`);
      const titles = new Map<string, string>([[d.goal.id, d.goal.title], ...d.children.map((c) => [c.id, c.title] as [string, string])]);
      return [
        formatGoal(d.goal),
        d.parent ? `所属大目标：${d.parent.title}（id=${d.parent.id}）` : "",
        d.children.length ? `## 子目标\n${formatGoalTree([{ ...d.goal, children: d.children }]).split("\n").slice(1).join("\n")}` : "",
        `## 记录\n${formatLogs(d.logs, ctx, titles)}`,
        `## 进度变更\n${d.events.length ? d.events.map((e) => formatEvent(e, ctx)).join("\n") : "（无）"}`,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  );

  const goalFields = {
    description: z.string().optional(),
    status: goalStatus.optional(),
    important: z.boolean().optional().describe("大目标：重要"),
    urgent: z.boolean().optional().describe("大目标：紧急（截止日期 7 天内自动算紧急）"),
    dueDate: dateStr.nullable().optional().describe("大目标截止日期"),
    manualProgress: z.number().min(0).max(1).optional().describe("大目标没有子目标时的手动进度 0-1"),
    weight: z.number().min(0).optional().describe("细分目标权重，默认 1"),
    targetValue: z.number().positive().nullable().optional().describe("累积型：目标总量"),
    unit: z.string().nullable().optional().describe("累积型：单位，如 页、km"),
    targetCount: z.number().int().positive().nullable().optional().describe("习惯型：每周期次数"),
    period: habitPeriod.nullable().optional().describe("习惯型：day 或 week"),
    startDate: dateStr.nullable().optional().describe("习惯型：开始日期，默认今天"),
    endDate: dateStr.nullable().optional().describe("习惯型：结束日期，可空"),
    plannedDate: dateStr.nullable().optional().describe("一次性：计划日期，会出现在当天的每日任务里"),
  };

  tool(
    "create_goal",
    "新建目标。不带 parentId 是大目标；带 parentId 是细分目标，必须给 kind（one_time/cumulative/habit）及对应字段。结构性改动，先征得用户同意。",
    {
      parentId: z.string().optional().describe("所属大目标 id；只能挂在大目标下（最多两层）"),
      title: z.string(),
      kind: subgoalKind.optional(),
      ...goalFields,
    },
    async (args) => {
      const g = await api.post<GoalView>("/api/goals", args);
      return `已创建：\n${formatGoal(g)}`;
    },
  );

  tool(
    "update_goal",
    "修改目标字段。改权重、状态等结构性改动先征得用户同意；只调进度请用 adjust_progress。",
    { id: z.string(), title: z.string().optional(), ...goalFields, reason: z.string().optional().describe("进度相关字段变化时写进变更历史") },
    async ({ id, ...patch }) => {
      const g = await api.patch<GoalView>(`/api/goals/${encodeURIComponent(id)}`, patch);
      return `已更新：\n${formatGoal(g)}`;
    },
  );

  tool(
    "adjust_progress",
    "调整进度并写入变更历史（网页上可一键撤销）。currentValue 可用 delta 增减；manualProgress 为 0-1；必须写 reason。",
    {
      goalId: z.string(),
      field: progressField,
      value: z.union([z.number(), goalStatus]).optional().describe("设为该值"),
      delta: z.number().optional().describe("仅 currentValue：增减量"),
      reason: z.string().min(1).describe("为什么调整，必填"),
      logEntryId: z.string().optional().describe("由哪条记录引起"),
    },
    async ({ goalId, ...body }, ctx) => {
      const parsed = adjustProgressInput.parse(body);
      const r = await api.post<{ goal: GoalView; event: ProgressEvent }>(`/api/goals/${encodeURIComponent(goalId)}/adjust`, parsed);
      return `已调整：\n${formatGoal(r.goal)}\n${formatEvent(r.event, ctx)}`;
    },
  );

  // ---------- 记录 ----------

  tool(
    "add_log",
    "记一条做过的事。关联子目标并给 amount 时：累积型增加 currentValue，一次性标记完成（amount 填 1），习惯型算一次打卡。",
    {
      content: z.string().min(1).describe("做了什么"),
      goalId: z.string().optional().describe("关联的细分目标 id"),
      amount: z.number().optional().describe("累积型的增量；一次性完成记 1；习惯型打卡次数，默认 1"),
      minutes: z.number().int().min(0).optional(),
      date: dateStr.optional().describe("默认今天"),
      refs: refsShape,
      analyze: z.boolean().optional().describe("是否让服务器端模型粗分析，默认 true"),
      clientId: clientIdShape,
    },
    async ({ refs, clientId, ...rest }, ctx) => {
      const l = await api.post<LogEntry>("/api/logs", {
        ...rest,
        refs: await withRefs(refs),
        clientId: clientId ?? crypto.randomUUID(),
      });
      return `已记录：\n${formatLog(l, ctx)}`;
    },
  );

  tool(
    "list_logs",
    "查看记录。analysisStatus=pending/failed 可找出服务器没分析成功的记录，由你补做后用 update_log 写回。",
    {
      date: dateStr.optional(),
      from: dateStr.optional(),
      to: dateStr.optional(),
      goalId: z.string().optional(),
      analysisStatus: analysisStatus.optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    async (q, ctx) => {
      const [logs, tree] = await Promise.all([
        api.get<LogEntry[]>("/api/logs", q),
        api.get<GoalNode[]>("/api/goals"),
      ]);
      return formatLogs(logs, ctx, goalTitleMap(tree));
    },
  );

  tool(
    "update_log",
    "修改一条记录，或写回你补做的分析（analysisStatus=done + analysis）。改 amount/goalId 时服务器会相应调整进度。",
    {
      id: z.string(),
      content: z.string().optional(),
      goalId: z.string().nullable().optional(),
      amount: z.number().nullable().optional(),
      minutes: z.number().int().min(0).nullable().optional(),
      date: dateStr.optional(),
      analysisStatus: analysisStatus.optional(),
      analysis: z
        .object({
          summary: z.string(),
          tags: z.array(z.string()),
          matchedGoalId: z.string().nullable(),
          suggestedAmount: z.number().nullable(),
          model: z.string().optional(),
        })
        .optional(),
    },
    async ({ id, ...patch }, ctx) => {
      const l = await api.patch<LogEntry>(`/api/logs/${encodeURIComponent(id)}`, patch);
      return `已更新：\n${formatLog(l, ctx)}`;
    },
  );

  // ---------- 日记 ----------

  tool(
    "add_journal",
    "写一条情绪/日记。日记属于敏感数据，只在用户要求时写。",
    {
      mood: z.number().int().min(1).max(10),
      energy: z.number().int().min(1).max(10).optional(),
      content: z.string().optional(),
      tags: z.array(z.string()).optional(),
      date: dateStr.optional(),
      clientId: clientIdShape,
    },
    async ({ clientId, ...rest }, ctx) => {
      const j = await api.post<JournalEntry>("/api/journal", { ...rest, clientId: clientId ?? crypto.randomUUID() });
      return `已写入：\n${formatJournal([j], ctx)}`;
    },
  );

  tool(
    "list_journal",
    "查看日记。内容敏感，不要转写进 save_agent_note，除非用户明确要求。",
    { from: dateStr.optional(), to: dateStr.optional(), limit: z.number().int().min(1).max(500).optional() },
    async (q, ctx) => formatJournal(await api.get<JournalEntry[]>("/api/journal", q), ctx),
  );

  // ---------- 决策 ----------

  tool(
    "create_decision",
    "新建一个待决策事项。先和用户问清背景和选项。",
    {
      title: z.string(),
      context: z.string().optional().describe("背景，Markdown"),
      options: z.array(z.object({ title: z.string(), detail: z.string().optional() })).optional(),
      goalIds: z.array(z.string()).optional(),
      reviewAt: dateStr.optional().describe("复盘日期"),
      clientId: clientIdShape,
    },
    async ({ clientId, ...rest }, ctx) => {
      const d = await api.post<Decision>("/api/decisions", { ...rest, clientId: clientId ?? crypto.randomUUID() });
      return `已创建：\n${formatDecision(d, ctx)}`;
    },
  );

  tool(
    "list_decisions",
    "列出决策记录。",
    { status: decisionStatus.optional(), limit: z.number().int().min(1).max(500).optional() },
    async (q, ctx) => {
      const list = await api.get<Decision[]>("/api/decisions", q);
      return list.length ? list.map((d) => formatDecision(d, ctx)).join("\n") : "（没有决策）";
    },
  );

  tool(
    "get_decision",
    "查看决策详情，包括各模型、agent、用户的上中下三策。",
    { id: z.string() },
    async ({ id }, ctx) => formatDecisionDetail(await api.get<DecisionDetail>(`/api/decisions/${encodeURIComponent(id)}`), ctx),
  );

  tool(
    "add_decision_opinion",
    "把你（agent）对某个决策的分析写上去：上策、中策、下策、建议、风险。选择权留给用户。",
    {
      decisionId: z.string(),
      sourceName: z.string().describe("你是谁，例如 claude-code、codex"),
      upper: z.string().describe("上策"),
      middle: z.string().describe("中策"),
      lower: z.string().describe("下策"),
      recommendation: z.string().optional(),
      risks: z.array(z.string()).optional(),
      text: z.string().optional().describe("其他补充"),
      clientId: clientIdShape,
    },
    async ({ decisionId, sourceName, clientId, ...content }, ctx) => {
      const o = await api.post<DecisionOpinion>(`/api/decisions/${encodeURIComponent(decisionId)}/opinions`, {
        sourceType: "agent",
        sourceName,
        content,
        clientId: clientId ?? crypto.randomUUID(),
      });
      return `已写入意见（${o.sourceName}，来自 ${o.machineName ?? ctx.machine}），id=${o.id}`;
    },
  );

  tool(
    "consult_models",
    "让服务器把这个决策同时发给所有已配置的云端模型，各自给出上中下三策。比较耗时。",
    { decisionId: z.string(), providers: z.array(z.string()).optional().describe("只问这几家，默认全部") },
    async ({ decisionId, providers }, ctx) => {
      await api.post<DecisionOpinion[]>(`/api/decisions/${encodeURIComponent(decisionId)}/consult`, { providers });
      return formatDecisionDetail(await api.get<DecisionDetail>(`/api/decisions/${encodeURIComponent(decisionId)}`), ctx);
    },
  );

  tool(
    "resolve_decision",
    "用户拍板后记录选择、理由和复盘日期；复盘时再调一次，填 outcome，status 设为 reviewed。",
    {
      id: z.string(),
      chosen: z.string().optional().describe("用户的选择"),
      rationale: z.string().optional().describe("理由"),
      reviewAt: dateStr.optional().describe("约定的复盘日期"),
      outcome: z.string().optional().describe("复盘时的实际结果"),
      status: decisionStatus.optional().describe("默认 decided；复盘写 reviewed"),
    },
    async ({ id, status, ...rest }, ctx) => {
      const d = await api.patch<Decision>(`/api/decisions/${encodeURIComponent(id)}`, {
        ...rest,
        status: status ?? (rest.outcome ? "reviewed" : "decided"),
      });
      return `已记录：\n${formatDecision(d, ctx)}`;
    },
  );

  // ---------- 笔记 ----------

  tool(
    "save_agent_note",
    "有意义的对话结束时，或用户说『记一下/同步』时调用：把要点、关联目标、引用的本机文件同步到服务器，别的电脑上的 agent 也能看到。不要放文件原文，也不要放日记内容。",
    {
      title: z.string(),
      summary: z.string().describe("对话要点和结论，Markdown"),
      goalIds: z.array(z.string()).optional(),
      refs: refsShape,
      clientId: clientIdShape,
    },
    async ({ refs, clientId, ...rest }, ctx) => {
      const n = await api.post<AgentNote>("/api/notes", {
        ...rest,
        refs: await withRefs(refs),
        clientId: clientId ?? crypto.randomUUID(),
      });
      return `已同步：\n${formatNote(n, ctx)}`;
    },
  );

  tool(
    "search_notes",
    "搜索各台电脑同步上来的 agent 笔记。",
    {
      q: z.string().optional().describe("关键词"),
      machine: z.string().optional().describe("只看某台机器"),
      goalId: z.string().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    async (q, ctx) => formatNotes(await api.get<AgentNote[]>("/api/notes", q), ctx),
  );

  // ---------- 文档 ----------

  tool(
    "get_doc",
    "读取 profile（用户自述）或 principles（个人原则）。",
    { key: docKey },
    async ({ key }, ctx) => formatDoc(await api.get<Doc>(`/api/docs/${key}`), DOC_TITLES[key], ctx),
  );

  tool(
    "update_doc",
    "整体替换 profile 或 principles。这是用户的价值观文件，只在用户明确要求时修改，改之前先给用户看改动。",
    { key: docKey, content: z.string() },
    async ({ key, content }, ctx) => {
      const d = await api.put<Doc>(`/api/docs/${key}`, { content });
      return `已更新：\n${formatDoc(d, DOC_TITLES[key], ctx)}`;
    },
  );

  return server;
}
