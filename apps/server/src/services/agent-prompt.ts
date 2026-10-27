// 服务器端 agent 的 system prompt 素材：vault/AGENTS.md（规则，电脑端和手机端共用一份）和 wiki/index.md。
import type { Ctx } from "../context.ts";
import type { ProviderConfig } from "../config.ts";

/** vault/AGENTS.md 读不到时用的简版规则 */
export const FALLBACK_RULES = `# 生活管理规则（简版：vault/AGENTS.md 暂时读不到）
- 先看总览里的 profile（用户自述）和 principles（个人原则）再回答；目标、进度、今天做了什么以工具查到的数据为准，不凭记忆。
- 用户说做了某件事：用 add_log 记下来，能对应到细分目标就带 goalId 和 amount（累积型填增量，一次性填 1，习惯型打卡默认 1）。
- 直接改进度只能用 adjust_progress，必须写 reason。
- 结构性改动（新增或删除目标、改权重、改状态、改 profile/principles）先问用户，得到同意再做。
- 决策：先问清背景、约束和可选项，给出上策、中策、下策和风险；选择权留给用户，用户定了用 resolve_decision 记录并约复盘日期。
- 日记（情绪、心事）是敏感数据，不要写进 agent 笔记，除非用户明确要求；只有用户要求时才写日记。
- 语气直接，不吹捧。用户的判断有问题就指出来，说明依据。你提建议，用户拍板。`;

const RULES_MAX = 40_000;
const INDEX_MAX = 30_000;

const cap = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n……（太长，已截断）` : s);

async function kbBody(ctx: Ctx, path: string): Promise<string | null> {
  if (!ctx.kb) return null;
  try {
    return (await ctx.kb.file(path))?.body.trim() || null;
  } catch (err) {
    console.error(`[agent] 读 ${path} 失败`, err);
    return null;
  }
}

/** vault 根目录的 AGENTS.md；没有知识库或读不到时返回简版规则 */
export async function vaultRules(ctx: Ctx): Promise<string> {
  const body = await kbBody(ctx, "AGENTS.md");
  return body ? cap(body, RULES_MAX) : FALLBACK_RULES;
}

/** wiki/index.md 正文；没有时 null */
export async function wikiIndex(ctx: Ctx): Promise<string | null> {
  const body = await kbBody(ctx, "wiki/index.md");
  return body ? cap(body, INDEX_MAX) : null;
}

function pick(ctx: Ctx, name: string | null): ProviderConfig | null {
  const ps = ctx.config.providers;
  return (name ? ps.find((p) => p.name === name) : undefined) ?? ps[0] ?? null;
}

/** 对话用的模型（LLM_AGENT_CHAT，没配就用第一家） */
export const chatProvider = (ctx: Ctx) => pick(ctx, ctx.config.agent.chat);
/** 消化和对话总结用的模型（LLM_AGENT_DIGEST，没配就用第一家） */
export const digestProvider = (ctx: Ctx) => pick(ctx, ctx.config.agent.digest);
