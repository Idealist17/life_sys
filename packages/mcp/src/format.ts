// 把服务器数据转成给 agent 看的文本。每条记录都带来源机器和时间；
// 别的机器上的文件引用要明确说明当前机器读不到。
import {
  QUADRANT_LABELS,
  type AgentNote,
  type DailyTask,
  type Decision,
  type DecisionDetail,
  type Doc,
  type GoalNode,
  type GoalView,
  type JournalDigest,
  type JournalEntry,
  type LogEntry,
  type Me,
  type Overview,
  type ProgressEvent,
  type Ref,
  type RefView,
} from "@life/shared";

export interface Ctx {
  machine: string;
  timeZone: string;
}

export function annotateRefs(refs: Ref[], ctx: Ctx): RefView[] {
  return refs.map((r) => ({ ...r, readableHere: r.machine === ctx.machine }));
}

export function formatTime(iso: string | null, ctx: Ctx): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: ctx.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

function src(machineName: string | null | undefined, iso: string | null, ctx: Ctx): string {
  const m = machineName ?? "?";
  const here = m === ctx.machine ? "，本机" : "";
  return `[来自 ${m}${here} · ${formatTime(iso, ctx)}]`;
}

export function formatRefs(refs: Ref[], ctx: Ctx, indent = "  "): string {
  if (!refs.length) return "";
  return annotateRefs(refs, ctx)
    .map((r) => {
      const loc = `${r.machine}:${r.workspace ? r.workspace + "/" : ""}${r.path}`;
      const note = r.note ? `（${r.note}）` : "";
      const flag = r.readableHere
        ? "本机可读（readable_here=true）"
        : `readable_here=false：该文件在 ${r.machine} 上，当前机器无法读取，只能依据摘要`;
      return `${indent}- 文件 ${loc}${note} — ${flag}`;
    })
    .join("\n");
}

export function formatMe(me: Me): string {
  return `当前机器：${me.machine.name}；今天：${me.today}（时区 ${me.timeZone}，每天从 ${me.dayStartHour}:00 开始）`;
}

export function formatDoc(doc: Doc, title: string, ctx: Ctx): string {
  const meta = doc.updatedAt ? `（更新于 ${formatTime(doc.updatedAt, ctx)}，来自 ${doc.machineName ?? "?"}）` : "（未填写）";
  return `## ${title}${meta}\n${doc.content.trim() || "（空）"}`;
}

function goalLine(g: GoalView, indent: string): string {
  const parts = [`${indent}- ${g.title}`, `进度 ${pct(g.progress)}`];
  if (!g.parentId) {
    parts.push(`${g.quadrant} ${QUADRANT_LABELS[g.quadrant].title}`);
    if (g.dueDate) parts.push(`截止 ${g.dueDate}`);
  } else {
    if (g.kind === "cumulative") parts.push(`累积 ${g.currentValue}/${g.targetValue ?? "?"}${g.unit ?? ""}`);
    if (g.kind === "habit" && g.habit) {
      const per = g.period === "week" ? "周" : "天";
      parts.push(
        `习惯 每${per}${g.targetCount}次，本${per} ${g.habit.currentPeriodCount}/${g.targetCount}，连续 ${g.habit.streak}${per}，遵守率 ${pct(g.habit.adherence)}`,
      );
    }
    if (g.kind === "one_time") parts.push(`一次性${g.plannedDate ? ` 计划 ${g.plannedDate}` : ""}`);
    if (g.weight !== 1) parts.push(`权重 ${g.weight}`);
  }
  if (g.status !== "active") parts.push(`状态 ${g.status}`);
  parts.push(`id=${g.id}`);
  return parts.join(" · ");
}

export function formatGoalTree(tree: GoalNode[]): string {
  if (!tree.length) return "（还没有目标）";
  return tree
    .map((p) => [goalLine(p, ""), ...p.children.map((c) => goalLine(c, "  "))].join("\n"))
    .join("\n");
}

export function formatGoal(g: GoalView): string {
  const lines = [goalLine(g, "")];
  if (g.description) lines.push(`  描述：${g.description}`);
  return lines.join("\n");
}

export function formatTasks(tasks: DailyTask[]): string {
  if (!tasks.length) return "（今天没有任务）";
  return tasks
    .map((t) => {
      const mark = t.done ? "[x]" : "[ ]";
      const count = t.kind === "habit" ? ` ${t.doneCount}/${t.targetCount}` : "";
      const overdue = t.overdue ? `（已过期，计划 ${t.plannedDate}）` : "";
      return `- ${mark} ${t.parentTitle} / ${t.title}${count}${overdue} · ${t.quadrant} · goalId=${t.goalId}`;
    })
    .join("\n");
}

export function formatLog(l: LogEntry, ctx: Ctx, goalTitles?: Map<string, string>): string {
  const goal = l.goalId ? (goalTitles?.get(l.goalId) ?? l.goalId) : "未关联";
  const nums = [l.amount != null ? `数量 ${l.amount}` : "", l.minutes != null ? `${l.minutes} 分钟` : ""]
    .filter(Boolean)
    .join("，");
  const head = `- ${l.date} ${src(l.machineName, l.createdAt, ctx)} ${l.source} · 目标：${goal}${nums ? ` · ${nums}` : ""} · 分析：${l.analysisStatus} · id=${l.id}`;
  const lines = [head, `  ${l.content}`];
  if (l.analysis?.summary) lines.push(`  服务器分析：${l.analysis.summary}${l.analysis.tags.length ? ` #${l.analysis.tags.join(" #")}` : ""}`);
  if (l.analysis?.error) lines.push(`  分析失败：${l.analysis.error}`);
  const refs = formatRefs(l.refs, ctx);
  if (refs) lines.push(refs);
  return lines.join("\n");
}

export function formatLogs(logs: LogEntry[], ctx: Ctx, goalTitles?: Map<string, string>): string {
  return logs.length ? logs.map((l) => formatLog(l, ctx, goalTitles)).join("\n") : "（没有记录）";
}

export function formatEvent(e: ProgressEvent, ctx: Ctx): string {
  const reverted = e.revertedAt ? `（已撤销 ${formatTime(e.revertedAt, ctx)}）` : "";
  return `- ${src(e.machineName, e.createdAt, ctx)} ${e.source} · ${e.field}: ${String(e.before)} → ${String(e.after)} · ${e.reason}${reverted} · id=${e.id}`;
}

export function formatJournalDigest(d: JournalDigest[]): string {
  if (!d.length) return "（近 7 天没有日记）";
  return d
    .map((j) => `- ${j.date} 情绪 ${j.mood}/10${j.energy != null ? ` 精力 ${j.energy}/10` : ""}${j.tags.length ? ` #${j.tags.join(" #")}` : ""}${j.excerpt ? ` · ${j.excerpt}` : ""}`)
    .join("\n");
}

export function formatJournal(entries: JournalEntry[], ctx: Ctx): string {
  if (!entries.length) return "（没有日记）";
  return entries
    .map((j) => {
      const head = `- ${j.date} ${src(j.machineName, j.createdAt, ctx)} 情绪 ${j.mood}/10${j.energy != null ? ` 精力 ${j.energy}/10` : ""}${j.tags.length ? ` #${j.tags.join(" #")}` : ""} · id=${j.id}`;
      return j.content ? `${head}\n  ${j.content.replace(/\n/g, "\n  ")}` : head;
    })
    .join("\n");
}

export function formatDecision(d: Decision, ctx: Ctx): string {
  const lines = [`- ${d.title} · ${d.status} ${src(d.machineName, d.createdAt, ctx)} · id=${d.id}`];
  if (d.chosen) lines.push(`  选择：${d.chosen}${d.rationale ? `；理由：${d.rationale}` : ""}`);
  if (d.reviewAt) lines.push(`  复盘日期：${d.reviewAt}`);
  if (d.outcome) lines.push(`  结果：${d.outcome}`);
  return lines.join("\n");
}

export function formatDecisionDetail(d: DecisionDetail, ctx: Ctx): string {
  const lines = [formatDecision(d, ctx)];
  if (d.context) lines.push(`  背景：${d.context.replace(/\n/g, "\n  ")}`);
  if (d.options.length) {
    lines.push("  选项：");
    for (const o of d.options) lines.push(`    - ${o.title}${o.detail ? `：${o.detail}` : ""}`);
  }
  if (d.goalIds.length) lines.push(`  关联目标：${d.goalIds.join(", ")}`);
  if (d.opinions.length) {
    lines.push("  各方意见：");
    for (const o of d.opinions) {
      const c = o.content;
      lines.push(`    * ${o.sourceType}:${o.sourceName} ${src(o.machineName, o.createdAt, ctx)}`);
      if (c.error) lines.push(`      调用失败：${c.error}`);
      if (c.upper) lines.push(`      上策：${c.upper}`);
      if (c.middle) lines.push(`      中策：${c.middle}`);
      if (c.lower) lines.push(`      下策：${c.lower}`);
      if (c.recommendation) lines.push(`      建议：${c.recommendation}`);
      if (c.risks?.length) lines.push(`      风险：${c.risks.join("；")}`);
      if (c.text) lines.push(`      ${c.text}`);
    }
  }
  return lines.join("\n");
}

export function formatNote(n: AgentNote, ctx: Ctx): string {
  const lines = [`- ${n.title} ${src(n.machineName, n.createdAt, ctx)} · id=${n.id}`, `  ${n.summary.replace(/\n/g, "\n  ")}`];
  if (n.goalIds.length) lines.push(`  关联目标：${n.goalIds.join(", ")}`);
  const refs = formatRefs(n.refs, ctx);
  if (refs) lines.push(refs);
  return lines.join("\n");
}

export function formatNotes(notes: AgentNote[], ctx: Ctx): string {
  return notes.length ? notes.map((n) => formatNote(n, ctx)).join("\n") : "（没有笔记）";
}

export function goalTitleMap(tree: GoalNode[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of tree) {
    m.set(p.id, p.title);
    for (const c of p.children) m.set(c.id, `${p.title} / ${c.title}`);
  }
  return m;
}

export function formatOverview(o: Overview): string {
  const ctx: Ctx = { machine: o.me.machine.name, timeZone: o.me.timeZone };
  const titles = goalTitleMap(o.goals);
  return [
    `# life_sys 总览`,
    formatMe(o.me),
    "记录上的 [来自 X] 表示写入它的机器。refs 指向的文件只在对应机器上，readable_here=false 的文件当前机器读不到。",
    formatDoc(o.docs.profile, "用户自述 profile", ctx),
    formatDoc(o.docs.principles, "个人原则 principles", ctx),
    `## 目标`,
    formatGoalTree(o.goals),
    `## 今日任务`,
    formatTasks(o.todayTasks),
    `## 今日记录`,
    formatLogs(o.todayLogs, ctx, titles),
    `## 近 7 天情绪`,
    formatJournalDigest(o.journal7d),
    `## 未决决策`,
    o.openDecisions.length ? o.openDecisions.map((d) => formatDecision(d, ctx)).join("\n") : "（无）",
    `## 最近的 agent 笔记`,
    formatNotes(o.recentNotes, ctx),
    o.unanalyzedLogs > 0
      ? `\n有 ${o.unanalyzedLogs} 条记录还没分析（pending/failed），可以用 list_logs analysisStatus=failed 或 pending 查看并补做。`
      : "",
  ]
    .filter((s) => s !== "")
    .join("\n\n");
}
