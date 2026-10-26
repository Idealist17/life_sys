// MCP 配置：环境变量优先，其次 ~/.config/life_sys/config.json。token 不进仓库。
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export interface McpConfig {
  serverUrl: string;
  token: string;
  /** 本机工作区名，写进 refs.workspace；默认取当前目录名 */
  workspace: string;
}

export const CONFIG_PATH = join(homedir(), ".config", "life_sys", "config.json");

export function loadConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  let file: { serverUrl?: string; token?: string; workspace?: string } = {};
  const path = env.LIFE_CONFIG ?? CONFIG_PATH;
  if (existsSync(path)) {
    try {
      file = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new Error(`配置文件 ${path} 不是合法 JSON：${(e as Error).message}`);
    }
  }
  const serverUrl = (env.LIFE_SERVER_URL || file.serverUrl || "http://localhost:8787").replace(/\/+$/, "");
  const token = env.LIFE_TOKEN || file.token || "";
  const workspace = env.LIFE_WORKSPACE || file.workspace || basename(process.cwd());
  return { serverUrl, token, workspace };
}
