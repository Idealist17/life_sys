// 服务器端 agent 复用 MCP 工具：进程内起 createMcpServer，请求经 ctx.selfFetch 进本服务，不走网络。
// 身份是专门的机器 server-agent，启动时换新 token，明文只在内存里。
import { connectInProcess, type ApiClient, type InProcessMcp, type McpConfig } from "@life/mcp/inprocess";
import type { Ctx } from "../context.ts";
import type { LlmTool } from "./llm.ts";
import { rotateToken } from "./machines.ts";
import { getSettings } from "./settings.ts";

export const AGENT_MACHINE = "server-agent";
export const AGENT_WORKSPACE = "life_vault";

/** 日记属于敏感数据：设置里没打开「日记给服务器模型」时，模型看不到这两个工具 */
const JOURNAL_TOOLS = new Set(["list_journal", "add_journal"]);

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface AgentBridge {
  /** 走 server-agent 身份的 REST 客户端（写笔记等） */
  api: ApiClient;
  /** 当前可用的 MCP 工具定义，按隐私设置过滤 */
  tools(): LlmTool[];
  call(name: string, input: Record<string, unknown>): Promise<ToolResult>;
}

const JOURNAL_HIDDEN_NOTE = "（用户没有打开「日记给服务器模型」，这里不提供日记内容）";

const bridges = new WeakMap<Ctx, Promise<AgentBridge>>();

/** 每个 ctx 一个桥，第一次用到时建立；失败了下次重试 */
export function getBridge(ctx: Ctx): Promise<AgentBridge> {
  let p = bridges.get(ctx);
  if (!p) {
    p = createBridge(ctx).catch((err) => {
      bridges.delete(ctx);
      throw err;
    });
    bridges.set(ctx, p);
  }
  return p;
}

async function createBridge(ctx: Ctx): Promise<AgentBridge> {
  const cfg: McpConfig = {
    serverUrl: "http://internal",
    token: rotateToken(ctx.db, AGENT_MACHINE, ctx.now()).token,
    workspace: AGENT_WORKSPACE,
  };
  // 每次请求都带当前 token；401（比如在网页上吊销了 server-agent）时换一次 token 重试
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const send = () =>
      ctx.selfFetch(
        new Request(String(input), {
          ...init,
          headers: { ...(init?.headers as Record<string, string> | undefined), authorization: `Bearer ${cfg.token}` },
        }),
      );
    let res = await send();
    if (res.status === 401) {
      cfg.token = rotateToken(ctx.db, AGENT_MACHINE, ctx.now()).token;
      res = await send();
    }
    return res;
  }) as typeof fetch;

  const mcp: InProcessMcp = await connectInProcess(cfg, fetchImpl);
  const all: LlmTool[] = (await mcp.listTools()).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const journalAllowed = () => getSettings(ctx.db).journalToLlm;

  return {
    api: mcp.api,
    tools: () => (journalAllowed() ? all : all.filter((t) => !JOURNAL_TOOLS.has(t.name))),
    async call(name, input) {
      if (!all.some((t) => t.name === name) || (JOURNAL_TOOLS.has(name) && !journalAllowed())) {
        return { text: `出错：没有工具 ${name}`, isError: true };
      }
      const r = await mcp.callTool(name, input);
      if (name === "get_overview" && !journalAllowed()) r.text = hideJournalSection(r.text);
      return r;
    },
  };
}

/** get_overview 输出里「近 7 天情绪」一节换成提示（服务器 /api/overview 本身不看这个设置） */
export function hideJournalSection(text: string): string {
  return text.replace(/(## 近 7 天情绪\n\n)[\s\S]*?(?=\n\n## |$)/, `$1${JOURNAL_HIDDEN_NOTE}`);
}
