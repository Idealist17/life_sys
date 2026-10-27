// 进程内连接：服务器端 agent 直接复用这里的 MCP 工具，不起子进程、不走网络。
// 工具实现只有 server.ts 一份；这里只是把 McpServer 和 Client 用内存传输接起来。
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createClient, type ApiClient } from "./client.ts";
import type { McpConfig } from "./config.ts";
import { createMcpServer } from "./server.ts";

export { ApiError, createClient, type ApiClient } from "./client.ts";
export type { McpConfig } from "./config.ts";
export { createMcpServer } from "./server.ts";

export interface McpToolInfo {
  name: string;
  description: string;
  /** JSON Schema（MCP SDK 由 zod 转出来的） */
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  text: string;
  isError: boolean;
}

export interface InProcessMcp {
  api: ApiClient;
  listTools(): Promise<McpToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult>;
  close(): Promise<void>;
}

/**
 * 起一个进程内 MCP 服务并连上客户端。cfg 对象按引用使用：之后改 cfg.token 立即生效（换 token 用）。
 * fetchImpl 决定请求怎么到达服务器，服务器端传进程内的 app.fetch。
 */
export async function connectInProcess(cfg: McpConfig, fetchImpl: typeof fetch): Promise<InProcessMcp> {
  const api = createClient(cfg, fetchImpl);
  const server = createMcpServer(api, cfg);
  const client = new Client({ name: "life_sys-server-agent", version: "0.1.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
  return {
    api,
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));
    },
    async callTool(name, args) {
      const r = (await client.callTool({ name, arguments: args })) as {
        content?: Array<{ type: string; text?: string }>;
        isError?: boolean;
      };
      const text = (r.content ?? [])
        .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
        .join("\n");
      return { text, isError: !!r.isError };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
