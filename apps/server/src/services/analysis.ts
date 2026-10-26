// 服务器端粗分析：POST /api/logs 之后在后台跑。输入只有记录和目标，不含日记。
import { and, desc, eq, ne } from "drizzle-orm";
import { logAnalysisOutput, SERVER_LLM_MAX_DELTA_RATIO, type LogAnalysis } from "@life/shared";
import type { ProviderConfig } from "../config.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { completeJson } from "./llm.ts";
import { changeField, getGoal, type LogRow, truncate } from "./progress.ts";

const logs = schema.logEntries;

export function analyzerOf(ctx: Ctx): ProviderConfig | null {
  const { providers, analyzer } = ctx.config;
  if (!providers.length) return null;
  return providers.find((p) => p.name === analyzer) ?? providers[0]!;
}

const SYSTEM = `你是个人目标管理系统的记录分析器。用户会给你一条"今天做了什么"的记录、他的目标列表和最近几条记录。
只输出一个 JSON 对象，不要任何其他文字，字段：
- matchedGoalId: 这条记录最对应的细分目标 id（必须来自列表，且只能选细分目标），没有合适的就 null
- suggestedAmount: 对累积型目标，按记录内容推断的完成数量（单位同目标单位）；无法判断或不是累积型就 null
- summary: 一句话中文摘要，不超过 50 字
- tags: 0-5 个中文短标签`;

function buildPrompt(ctx: Ctx, log: LogRow): string {
  const db = ctx.db;
  const goals = db.select().from(schema.goals).all();
  const active = goals.filter((g) => g.status === "active");
  const parents = active.filter((g) => !g.parentId);
  const lines: string[] = [];
  for (const p of parents) {
    lines.push(`- [大目标] ${p.title}`);
    for (const c of active.filter((g) => g.parentId === p.id)) {
      const detail =
        c.kind === "cumulative"
          ? `累积型，目标 ${c.targetValue ?? "?"}${c.unit ?? ""}，已完成 ${c.currentValue}${c.unit ?? ""}`
          : c.kind === "habit"
            ? `习惯型，每${c.period === "week" ? "周" : "天"} ${c.targetCount ?? 1} 次`
            : "一次性";
      lines.push(`  - id=${c.id} 「${c.title}」 ${detail}`);
    }
  }
  const titleOf = new Map(goals.map((g) => [g.id, g.title]));
  const recent = db
    .select()
    .from(logs)
    .where(ne(logs.id, log.id))
    .orderBy(desc(logs.date), desc(logs.createdAt))
    .limit(10)
    .all()
    .map((l) => `- ${l.date}${l.goalId ? ` [${titleOf.get(l.goalId) ?? "?"}]` : ""} ${truncate(l.content, 80)}${l.amount != null ? `（数量 ${l.amount}）` : ""}`);

  const linked = log.goalId ? getGoal(db, log.goalId) : undefined;
  const parts = [
    "## 目标列表",
    lines.length ? lines.join("\n") : "（暂无进行中的目标）",
    "## 最近记录",
    recent.length ? recent.join("\n") : "（无）",
    "## 待分析的记录",
    `日期：${log.date}`,
    `内容：${log.content}`,
  ];
  if (log.amount != null) parts.push(`用户填的数量：${log.amount}`);
  if (log.minutes != null) parts.push(`用时：${log.minutes} 分钟`);
  if (linked) {
    parts.push(
      `用户已经把它关联到「${linked.title}」(id=${linked.id})。matchedGoalId 填这个 id，suggestedAmount 填 null，只需要给 summary 和 tags。`,
    );
  }
  return parts.join("\n");
}

/** 跑一次粗分析并落库。不抛异常：失败写进 analysis.error */
export async function analyzeLog(ctx: Ctx, logId: string): Promise<void> {
  const provider = analyzerOf(ctx);
  const log = ctx.db.select().from(logs).where(eq(logs.id, logId)).get();
  if (!log) return;
  if (!provider) {
    ctx.db.update(logs).set({ analysisStatus: "skipped" }).where(eq(logs.id, logId)).run();
    return;
  }
  const hadGoal = log.goalId !== null;
  let out;
  try {
    out = await completeJson(ctx.llm, provider, { system: SYSTEM, user: buildPrompt(ctx, log) }, logAnalysisOutput);
  } catch (err) {
    const analysis: LogAnalysis = {
      summary: "",
      tags: [],
      matchedGoalId: null,
      suggestedAmount: null,
      model: provider.model,
      error: err instanceof Error ? err.message : String(err),
    };
    ctx.db
      .update(logs)
      .set({ analysisStatus: "failed", analysis, updatedAt: ctx.now().toISOString() })
      .where(eq(logs.id, logId))
      .run();
    return;
  }

  ctx.db.transaction((tx) => {
    // 模型调用期间记录可能被改或删，重新读一次
    const fresh = tx.select().from(logs).where(eq(logs.id, logId)).get();
    if (!fresh) return;
    const ts = ctx.now().toISOString();
    let matchedGoalId = out.matchedGoalId;
    let suggestedAmount = out.suggestedAmount;
    if (hadGoal) {
      matchedGoalId = log.goalId;
      suggestedAmount = null;
    }
    const matched = matchedGoalId ? getGoal(tx, matchedGoalId) : undefined;
    // 只认进行中的细分目标
    if (!matched || !matched.parentId || matched.status !== "active") {
      if (!hadGoal) {
        matchedGoalId = null;
        suggestedAmount = null;
      }
    }
    const analysis: LogAnalysis = {
      summary: out.summary,
      tags: out.tags,
      matchedGoalId,
      suggestedAmount,
      model: provider.model,
    };
    const patch: Partial<LogRow> = { analysisStatus: "done", analysis, updatedAt: ts };

    // 自动生效的边界：用户没关联目标、模型匹配到累积型、建议数量为正，单次不超过目标总量的 20%
    if (
      !hadGoal &&
      fresh.goalId === null &&
      matched?.parentId &&
      matched.status === "active" &&
      matched.kind === "cumulative" &&
      matched.targetValue &&
      suggestedAmount &&
      suggestedAmount > 0
    ) {
      const cap = SERVER_LLM_MAX_DELTA_RATIO * matched.targetValue;
      const applied = Math.min(suggestedAmount, cap);
      const capped = applied < suggestedAmount;
      changeField(
        tx,
        ctx,
        matched,
        "currentValue",
        matched.currentValue + applied,
        `服务器粗分析：${truncate(out.summary || fresh.content)}${capped ? `（建议 ${suggestedAmount}，按上限 ${Math.round(SERVER_LLM_MAX_DELTA_RATIO * 100)}% 只加 ${applied}）` : ""}`,
        { source: "server_llm", machineId: null },
        fresh.id,
      );
      patch.goalId = matched.id;
      patch.amount = applied;
    }
    tx.update(logs).set(patch).where(and(eq(logs.id, logId))).run();
  });
}
