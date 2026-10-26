// 服务入口：读环境变量 → 开库并迁移 → 监听端口。
import { ConfigError, loadConfig, loadRootEnv, resolveDatabasePath } from "./config.ts";
import { createApp } from "./app.ts";
import { openDatabase } from "./db/index.ts";

loadRootEnv();

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(`配置错误：${err.message}`);
    process.exit(1);
  }
  throw err;
}

const dbPath = resolveDatabasePath(process.env);
const { db } = openDatabase(dbPath);
const { app } = createApp({ db, config });
const port = Number(process.env.PORT || 8787);

const server = Bun.serve({ port, fetch: app.fetch });
console.log(`life_sys server 已启动：http://localhost:${server.port}`);
console.log(`数据库：${dbPath}`);
console.log(`服务器端模型：${config.providers.length ? config.providers.map((p) => p.name).join(", ") : "未配置（粗分析跳过）"}`);
