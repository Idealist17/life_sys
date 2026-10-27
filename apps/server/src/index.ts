// 服务入口：读环境变量 → 开库并迁移 → 知识库初始化和定时同步 → 监听端口。
import { ConfigError, loadConfig, loadRootEnv, resolveDatabasePath } from "./config.ts";
import { createApp } from "./app.ts";
import { openDatabase } from "./db/index.ts";
import { createKbService, type KbServiceImpl } from "./services/kb.ts";
import { recoverKbJobs } from "./services/kb-inbox.ts";
import { makeDigest } from "./services/agent-digest.ts";
import { sweepIdleConversations } from "./services/agent-chat.ts";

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
const { db, sqlite } = openDatabase(dbPath);

// 上次进程没跑完的消化任务标为失败，可以手动重试
const interrupted = recoverKbJobs(db);
if (interrupted) console.log(`消化任务：${interrupted} 个因服务重启中断，已标为失败`);

let kb: KbServiceImpl | null = null;
if (config.vault.dir) {
  kb = createKbService({ dir: config.vault.dir, remote: config.vault.remote, sshKey: config.vault.sshKey, sqlite });
  // 初始化失败不退出：错误记在 syncError，网页上能看到，之后定时同步会再试
  await kb.init();
  const tree = await kb.tree();
  console.log(`知识库：${config.vault.dir}（${config.vault.remote ?? "仅本地"}），${tree.entries.length} 个文件${tree.syncError ? `，同步出错：${tree.syncError}` : ""}`);
  if (config.vault.syncIntervalSec > 0) {
    let syncing = false;
    let lastError: string | null = null;
    setInterval(async () => {
      if (syncing) return;
      syncing = true;
      try {
        const t = await kb!.sync();
        // 同一个错误只打一次，避免每两分钟刷屏
        if (t.syncError && t.syncError !== lastError) console.error("[kb] 同步失败：", t.syncError);
        else if (!t.syncError && lastError) console.log("[kb] 同步恢复正常");
        lastError = t.syncError;
      } catch (err) {
        console.error("[kb] 同步失败：", err);
      } finally {
        syncing = false;
      }
    }, config.vault.syncIntervalSec * 1000);
  }
} else {
  console.log("知识库：未配置（VAULT_DIR 为空）");
}

const { app, ctx } = createApp({ db, config, kb, makeDigest });

// 30 分钟没新消息的对话自动结束并写笔记；每 5 分钟扫一次
let sweeping = false;
setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    const n = await sweepIdleConversations(ctx);
    if (n) console.log(`[chat] 自动结束 ${n} 个闲置对话`);
  } catch (err) {
    console.error("[chat] 扫描闲置对话失败：", err);
  } finally {
    sweeping = false;
  }
}, 5 * 60_000);

const port = Number(process.env.PORT || 8787);

const server = Bun.serve({ port, fetch: app.fetch });
console.log(`life_sys server 已启动：http://localhost:${server.port}`);
console.log(`数据库：${dbPath}`);
console.log(`服务器端模型：${config.providers.length ? config.providers.map((p) => p.name).join(", ") : "未配置（粗分析跳过）"}`);
