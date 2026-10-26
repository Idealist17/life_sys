#!/usr/bin/env bun
// life_sys MCP 服务（stdio）。stdout 是协议通道，日志只写 stderr。
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createClient } from "./client.ts";
import { loadConfig } from "./config.ts";
import { createMcpServer } from "./server.ts";

const cfg = loadConfig();
if (!cfg.token) {
  console.error("[life_sys mcp] 没有 token：工具调用会报错。设置 LIFE_TOKEN 或 ~/.config/life_sys/config.json");
}
const server = createMcpServer(createClient(cfg), cfg);
await server.connect(new StdioServerTransport());
console.error(`[life_sys mcp] 已启动，服务器 ${cfg.serverUrl}，工作区 ${cfg.workspace}`);
