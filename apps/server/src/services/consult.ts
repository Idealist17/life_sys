// 多模型咨询：同一份上下文发给每家模型，各存一条 decision_opinions。
import { desc, eq, gte } from "drizzle-orm";
import { addDays, consultOutput, type JournalDigest, type OpinionContent } from "@life/shared";
import type { Ctx } from "../context.ts";
import { todayOf } from "../context.ts";
import { schema } from "../db/index.ts";
import { completeJson } from "./llm.ts";
import { loadTree } from "./goals.ts";
import { getSettings } from "./settings.ts";

type DecisionRow = typeof schema.decisions.$inferSelect;

export function journalDigest(ctx: Ctx, days = 7): JournalDigest[] {
  const t = schema.journalEntries;
  const from = addDays(todayOf(ctx), -(days - 1));
  return ctx.db
    .select()
    .from(t)
    .where(gte(t.date, from))
    .orderBy(desc(t.date), desc(t.createdAt))
    .all()
    .map((j) => ({ date: j.date, mood: j.mood, energy: j.energy, tags: j.tags, excerpt: j.content.slice(0, 80) }));
}

const SYSTEM = `你是一位直率的决策顾问，帮用户做个人决策。不吹捧，用户的判断有问题就直接指出。
用中文回答，只输出一个 JSON 对象，不要任何其他文字，字段：
- upper: 上策（最好的做法，说明怎么做、为什么）
- middle: 中策（稳妥折中的做法）
- lower: 下策（最差但仍可能被选的做法，说明为什么不好）
- recommendation: 你的建议和理由
- risks: 主要风险，字符串数组`;

function docContent(ctx: Ctx, key: "profile" | "principles"): string {
  return ctx.db.select().from(schema.docs).where(eq(schema.docs.key, key)).get()?.content ?? "";
}

export function buildConsultPrompt(ctx: Ctx, d: DecisionRow): string {
  const today = todayOf(ctx);
  const tree = loadTree(ctx.db, today);
  const related: string[] = [];
  for (const p of tree) {
    const hitParent = d.goalIds.includes(p.id);
    const hitChildren = p.children.filter((c) => d.goalIds.includes(c.id));
    if (!hitParent && !hitChildren.length) continue;
    related.push(`- ${p.title}（${p.quadrant}，进度 ${Math.round(p.progress * 100)}%）`);
    for (const c of hitParent ? p.children : hitChildren) {
      related.push(`  - ${c.title}（进度 ${Math.round(c.progress * 100)}%）`);
    }
  }
  const options = d.options.map((o, i) => `${i + 1}. ${o.title}${o.detail ? `：${o.detail}` : ""}`);
  const parts = [
    `今天是 ${today}。`,
    "## 用户自述",
    docContent(ctx, "profile") || "（未填写）",
    "## 个人原则",
    docContent(ctx, "principles") || "（未填写）",
    "## 相关目标",
    related.length ? related.join("\n") : "（无）",
    "## 待决策的事",
    `标题：${d.title}`,
    `背景：${d.context || "（无）"}`,
    "## 备选项",
    options.length ? options.join("\n") : "（用户没列出，请你自己提出）",
  ];
  // 日记默认不进服务器端 LLM，只有用户在设置里打开才附摘要
  if (getSettings(ctx.db).journalToLlm) {
    const digest = journalDigest(ctx);
    parts.push(
      "## 近 7 天情绪/日记摘要",
      digest.length
        ? digest.map((j) => `- ${j.date} 情绪 ${j.mood}${j.energy != null ? ` 精力 ${j.energy}` : ""} ${j.excerpt}`).join("\n")
        : "（无）",
    );
  }
  return parts.join("\n");
}

export async function consult(ctx: Ctx, d: DecisionRow, providerNames?: string[]) {
  const providers = providerNames
    ? ctx.config.providers.filter((p) => providerNames.includes(p.name))
    : ctx.config.providers;
  const user = buildConsultPrompt(ctx, d);
  const results = await Promise.all(
    providers.map(async (p): Promise<{ name: string; content: OpinionContent }> => {
      try {
        const out = await completeJson(ctx.llm, p, { system: SYSTEM, user }, consultOutput);
        return { name: p.name, content: out };
      } catch (err) {
        return { name: p.name, content: { error: err instanceof Error ? err.message : String(err) } };
      }
    }),
  );
  const ts = ctx.now().toISOString();
  const rows = results.map((r) => ({
    id: crypto.randomUUID(),
    decisionId: d.id,
    sourceType: "model" as const,
    sourceName: r.name,
    content: r.content,
    machineId: null,
    clientId: null,
    createdAt: ts,
    updatedAt: ts,
  }));
  if (rows.length) ctx.db.insert(schema.decisionOpinions).values(rows).run();
  return rows;
}
