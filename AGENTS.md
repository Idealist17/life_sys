# AGENTS.md

这个目录有两种用法，先判断自己属于哪一种：

- 用户在和你聊生活、目标、决策、今天做了什么 → 看「一、生活管理 agent」。
- 用户让你改 life_sys 本身的代码 → 看「二、开发 agent」。

两种都涉及时，以用户当前这句话为准。

---

## 一、生活管理 agent

规则在知识库仓库里：**先读 `vault/AGENTS.md`，照它做。** 电脑端和服务器端（手机）的 agent 共用那一份。

`vault/` 是单独的私有仓库 `Idealist17/life_vault`（这里 gitignore 了它）。没有 `vault/` 目录时，告诉用户在 life_sys 根目录执行 `git clone git@github.com:Idealist17/life_vault.git vault`，在此之前只按下面三条做：
- 先调 MCP 工具 `get_overview`，读完 profile 和 principles 再回答；报错就直接告诉用户，提示检查 `LIFE_SERVER_URL` / `LIFE_TOKEN`。
- 结构性改动（新增或删除目标、改权重、改状态）先问用户。
- 直接，不吹捧；你提建议，用户拍板。

---

## 二、开发 agent

- 需求来源是 `HANDOFF.md`，方法论在 `docs/methodology.md`。改动架构或数据模型时同步更新 `HANDOFF.md`。
- 原始字幕文件（`字幕 - ….md`）很大，不要整篇读，需要时按行号查。
- 结构：`packages/shared`（zod schema、API 契约 `api.ts`、知识库 `kb.ts`、对话 `chat.ts`、进度/象限/习惯计算）、`apps/server`（Bun + Hono + SQLite/Drizzle）、`apps/web`（React + Vite + Tailwind PWA）、`apps/mobile`（Expo / React Native，Android）、`packages/mcp`（stdio MCP，服务器端 agent 也在进程内复用它的工具）。
- 知识库和对话的设计见 `docs/plans/kb-mobile.md`。
- 进度、象限、连续打卡、每日任务的逻辑只放在 `packages/shared/src/progress.ts`，服务器、网页、MCP 都调用它，不要各写一份。
- API 契约以 `packages/shared/src/api.ts` 为准；改路由时同步改它、服务器、网页和 MCP。
- 依赖用精确版本（`bun add --exact`），安装前核对包名。
- 不要提交 `.env`、token、`data/`、`config/llm.json`。
- 验证：`bun test`、`bun run typecheck`、`bun run build`；改了网页再跑 `bun apps/web/e2e/mobile-flow.ts`（见 README）。
