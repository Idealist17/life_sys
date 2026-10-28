# life_sys 交接文档

写给接手开发的 agent。先读完本文，再读 `docs/methodology.md`。用户用中文交流，界面和文档也用中文。

## 0. 当前状态

- 2026-10-26：第一版已按本文实现（shared / server / mcp / web / deploy）。验证结果见 README 末尾"验证情况"。
- 2026-10-27：第二版加了知识库、服务器端 agent（网页/手机对话、投喂消化）和 Android 应用，设计见 `docs/plans/kb-mobile.md`，实现补充见第 20 节。
- 实现时对本文的补充和解释写在第 19、20 节；改架构或数据模型时同步更新本文。

## 1. 用户与环境

- 用户是程序员，工作区分散在多台电脑上。
- 本机：macOS 26.5 arm64，时区 Asia/Shanghai。
- 已装：node 25.7.0、bun 1.3.8、pnpm 10.28.1、python 3.12、uv、docker 28.5.2、git 2.50.1、sqlite3 3.50.6、claude 2.1.128、codex-cli 0.163.0。
- 已装 Microsoft Edge，没有 Chrome。浏览器自动化测试用 `playwright-core` 加 `channel: 'msedge'`。
- 服务器信息用户之后给，现在不部署。

## 2. 用户需求（按用户原意整理，编号后面会引用）

R1. 目标追踪。目标很多，有轻重缓急，按四象限（重要/紧急）管理。
R2. 目标分两层：大目标，以及从大目标拆出来的细分目标。像游戏任务系统，细分目标可以是每日任务，一点点累积；大目标有进度条。
R3. 要有一个页面记录今日做的事：某个细分目标完成了多少、具体做了什么。网页端能管理、查看，也能简单手写录入完成事项；agent 分析这些记录，调整大目标进度，并把做过的事记下来。
R4. 电脑端的 agent 既能读服务器上的数据，也能读本机工作区。用户会在对话框里 @ 本机文件，让 agent 结合目标系统给意见。工作区内容可能很大，不上传服务器，由本地 agent 直接读。
R5. 服务器和各台电脑之间要同步信息：电脑上的 agent 和用户聊完，把结果同步到服务器，别的电脑上的 agent 也能读到。必须记录每条信息来自哪台电脑；A 电脑工作区里的内容，B 电脑上的 agent 可能读不到，这一点要让 agent 知道。
R6. 先在本地跑起来，之后用户给服务器信息再部署。
R7. 本地 `/Users/chiu/life_sys` 就是工作区，用户之后直接在这里打开 Claude Code 或 Codex 等工具。
R8. 部署在用户自己的服务器上，网页形式，各设备随时访问；以后考虑做安卓 App。

## 3. 已确认的决策

| 项 | 结论 | 来源 |
|---|---|---|
| 技术栈 | TypeScript 全栈 | 用户选择 |
| 后端 | Bun + Hono + SQLite（Drizzle） | 我的推荐，用户认可 TypeScript 方案 |
| 前端 | React + Vite + Tailwind，做成 PWA | 同上 |
| 安卓 | 先 PWA，之后 Capacitor 套壳，API 不用改 | 同上 |
| 分析时机 | 两者结合：服务器用便宜模型即时粗分析，本地 agent 再做深度复盘和修正 | 用户选择 |
| 第一版模块 | 目标系统、每日记录、决策记录、情绪/日记 | 用户选择 |
| 第一版不做 | 健康数据（可穿戴设备、饮食、睡眠） | 用户没选，预留扩展即可 |
| 进度算法 | 子目标加权自动算；agent 可调权重、修正数值 | 用户选择 |
| agent 接入 | MCP（stdio），Claude Code 和 Codex 都用 | 我的方案 |
| 工作区文件 | 不上传服务器，只存引用和摘要 | R4 |

## 4. 用户没明确回答的点，先按默认值做，并在 README 里写明

1. 情绪/日记是否允许发给云端模型：用户没答。默认不允许。服务器端的粗分析和多模型咨询都不读日记；本地 agent 在用户的对话里看到日记是另一回事（用户自己的会话）。做成设置项，默认关。
2. 象限怎么存：大目标上存 `important`、`urgent` 两个布尔值，再加可选 `due_date`。有效紧急度 = `urgent` 或 `due_date` 在 7 天内。细分目标不单独设象限，显示时继承大目标。
3. "一天"的分界：默认 00:00。程序员常熬夜，做成配置项 `DAY_START_HOUR`，用户想改可以改成 4。
4. 服务器端自动改进度的边界：用户明确给了数量的，直接生效；LLM 推断出来的进度调整，在幅度限制内自动生效，但每一次都写 `progress_events`，网页上一键撤销；新增/删除目标、改权重这类结构性改动只生成建议，等用户或本地 agent 确认。
5. 服务器端用哪些模型、API key：用户之后提供。没有 key 时服务器端分析整体跳过，不报错。

## 5. 总体架构

```
 浏览器 / PWA / 之后的 Android 壳
            │  HTTPS，cookie 会话
            ▼
 ┌──────────────────────────────────────┐
 │ apps/server  (Bun + Hono)            │
 │  · REST API                          │
 │  · 托管 apps/web 的构建产物          │
 │  · SQLite（唯一数据源）              │
 │  · 服务器端 LLM：粗分析、多模型咨询  │
 └──────────────────────────────────────┘
            ▲  HTTPS，Bearer token（每台电脑一个）
            │
 ┌──────────┴───────────┐     ┌──────────────────────┐
 │ 电脑 A               │     │ 电脑 B               │
 │ Claude Code / Codex  │     │ Claude Code / Codex  │
 │   ├ 本机文件（@引用）│     │   ├ 本机文件         │
 │   └ packages/mcp     │     │   └ packages/mcp     │
 └──────────────────────┘     └──────────────────────┘
```

要点：

- 服务器是唯一数据源。电脑端第一版不做本地副本，也不做离线队列，全部通过 MCP 工具读写服务器。
- 本机文件由 agent 自己读，从不经过 MCP 或服务器。
- 每台电脑一个 token，token 绑定一个机器记录。服务器靠 token 知道来源，不靠客户端自己报的机器名（可以伪造）。网页登录的来源记为机器 `web`。

## 6. 数据模型（Drizzle + SQLite）

时间戳存 UTC ISO 字符串；`date` 字段存按配置时区、配置分界算出的 `YYYY-MM-DD`。主键用 UUID 文本。所有表带 `created_at`、`updated_at`。

**machines**：`id, name, kind(web|computer), token_hash, last_seen_at`。token 只存哈希，明文只在创建时显示一次。

**goals**（大目标和细分目标共用一张表，最多两层）
- `id, parent_id(null=大目标), title, description, status(active|paused|done|dropped)`
- 大目标专用：`important, urgent, due_date`
- 细分目标专用：
  - `kind`：`one_time`（一次性）、`cumulative`（累积型）、`habit`（习惯型）
  - `weight`（默认 1）
  - cumulative：`target_value, current_value, unit`
  - habit：`target_count, period(day|week), start_date, end_date(可空)`
  - one_time：`planned_date(可空)`，用来出现在"今日任务"里
- `created_machine_id`

**log_entries**（今日做的事）
- `id, date, goal_id(可空), content, amount(可空，累积型的增量；一次性目标完成记 1), minutes(可空)`
- `source(user|agent)`，`machine_id`，`refs`（JSON，见第 8 节）
- `client_id`（可空，唯一，用于 agent 重试时去重）
- `analysis_status(pending|done|skipped|failed)`

**progress_events**（进度变更审计，可撤销）
- `id, goal_id, field, before, after, reason, source(user|agent|server_llm), machine_id, log_entry_id(可空), reverted_at(可空)`

**journal_entries**（情绪/日记）
- `id, date, mood(1-10), energy(1-10,可空), content, tags(JSON), machine_id`
- 默认不进服务器端 LLM。

**decisions**（决策记录）
- `id, title, context, options(JSON), status(open|decided|reviewed), chosen, rationale, decided_at, review_at(复盘日期), outcome, goal_ids(JSON), machine_id`

**decision_opinions**
- `id, decision_id, source_type(model|agent|user), source_name, content(JSON), machine_id`

**agent_notes**（电脑端 agent 同步上来的对话要点）
- `id, title, summary, goal_ids(JSON), refs(JSON), machine_id, client_id`

**docs**（`key` 主键：`profile`、`principles`）
- `profile`：用户自述（职业、阶段、约束）。
- `principles`：个人原则，对应方法论里的"价值观层"，用户在网页上维护。
- agent 每次启动都读这两份。

## 7. 进度与象限规则（放在 `packages/shared`，前后端和 MCP 共用，必须有单元测试）

细分目标进度，范围 0 到 1：

- one_time：完成为 1，否则为 0。
- cumulative：`clamp(current_value / target_value, 0, 1)`。
- habit：汇总用完成度。完成度 = 各周期 `min(打卡次数, target_count)` 之和 / （从 `start_date` 到有效结束日的周期数 × `target_count`），截断到 0–1。有效结束日 = `end_date`，没有则用父目标的 `due_date`。滚动窗口（没有 `end_date` 时最近 30 天，周习惯为最近 5 个自然周）算出的是遵守率，只和连续打卡一起在网页上展示，不参与汇总。

大目标进度：对未 `dropped`、且能计入的细分目标做加权平均，权重是 `weight`。没有 `end_date`、父目标也没有 `due_date` 的习惯不计入。没有任何可计入的细分目标时用大目标自己的 `manual_progress`（没有则是 0），不会因为一次打卡变成 100%。状态 `done` 的大目标固定显示 100%。

象限：Q1 重要且紧急（马上做）、Q2 重要不紧急（计划）、Q3 紧急不重要（快速处理）、Q4 都不是（有空再说）。

每日任务 = 所有当天应打卡的 habit 子目标 + `planned_date` 是今天的 one_time 子目标。

## 8. 来源与同步模型

这是 R5 的核心，不要简化掉。

1. 每条由 agent 写入的记录（log、note、decision 观点）都带 `machine_id`，由 token 推出来。
2. 本机文件引用 `refs` 的结构：`{ machine, workspace?, path, note? }`，`path` 用工作区相对路径。服务器只存引用和 agent 写的摘要，不存文件内容。
3. MCP 启动时用自己的 token 调 `GET /api/me` 得到本机的 `machine` 名。读取任何带 `refs` 的记录时，MCP 给每条 ref 加 `readable_here = (ref.machine === 本机)`，并在返回文本里明确写出"该文件在 <机器名> 上，当前机器无法读取，只能依据摘要"。
4. 返回给 agent 的每条记录都显示来源机器和时间。
5. 同一条请求带相同 `client_id` 时，服务器直接返回已有记录，不重复创建。

## 9. API 与 MCP 工具

REST 全部在 `/api` 下，网页用 cookie 会话，电脑端用 `Authorization: Bearer <token>`。输入输出都用 `packages/shared` 里的 zod schema 校验。

主要路由：

- 认证：`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/me`
- 机器：`GET/POST /api/machines`（创建时返回一次性明文 token）、`DELETE /api/machines/:id`
- 目标：`GET /api/goals`（带算好的进度和象限）、`POST /api/goals`、`GET/PATCH/DELETE /api/goals/:id`
- 记录：`GET /api/logs?date=`、`POST /api/logs`、`PATCH/DELETE /api/logs/:id`
- 进度：`GET /api/goals/:id/progress-events`、`POST /api/progress-events/:id/revert`
- 日记：`GET/POST/PATCH /api/journal`
- 决策：`GET/POST /api/decisions`、`PATCH /api/decisions/:id`、`POST /api/decisions/:id/opinions`、`POST /api/decisions/:id/consult`
- 笔记：`GET/POST /api/notes`
- 文档：`GET/PUT /api/docs/:key`
- 总览：`GET /api/overview`（一次返回目标树和进度、今日任务和今日记录、近 7 天日记摘要、未决决策、最近的 agent 笔记）

MCP 工具（`packages/mcp`，stdio，参数用 zod）：

- `get_overview`：会话开头调用，同时返回 `profile` 和 `principles`
- `list_goals`、`get_goal`、`create_goal`、`update_goal`
- `add_log`、`list_logs`
- `adjust_progress`：必须带 `reason`
- `add_journal`、`list_journal`
- `create_decision`、`add_decision_opinion`、`resolve_decision`、`list_decisions`
- `save_agent_note`：对话结束时把要点、关联目标、`refs` 同步上去
- `search_notes`
- `get_doc`、`update_doc`

MCP 的配置从环境变量 `LIFE_SERVER_URL`、`LIFE_TOKEN` 读取，或者读 `~/.config/life_sys/config.json`。token 不进仓库，`.mcp.json` 里不写 token。

## 10. 网页页面（移动端优先，响应式）

- 登录
- 今日：每日任务清单（勾选或填数量）、快速录入（选子目标、写做了什么、填数量）、今日记录列表、情绪快速打分
- 目标：四象限看板（可拖动调整象限），可切换成列表；大目标卡片带进度条
- 目标详情：子目标列表（像任务系统，显示类型和进度）、记录时间线、进度变更历史（带撤销）、编辑
- 日记：情绪曲线、日记列表
- 决策：列表；详情页并排展示各模型和 agent 的上中下三策，用户的选择、理由、复盘日期
- Agent 动态：agent_notes 列表，每条显示来源机器徽标
- 设置：机器和 token 管理、个人原则/自述编辑、模型提供方状态、隐私开关（日记是否允许进 LLM）、数据导出（JSON）
- PWA：manifest、图标、service worker（缓存静态资源即可，第一版不做离线写入）

## 11. 服务器端 LLM

- 模型提供方配置在 `config/llm.json`（gitignored）或环境变量：`[{ name, type: "openai"|"anthropic", baseUrl, apiKey, model }]`。`openai` 类型走兼容 `/chat/completions` 的接口，可接 DeepSeek、智谱、Kimi 等。直接用 `fetch`，不引 SDK。
- 粗分析（异步，不阻塞录入）：`POST /api/logs` 先存记录并应用用户给的数量，再后台调用便宜模型。输入是这条记录、相关目标及子目标、最近几条记录，不含日记。输出用 zod 校验的 JSON：匹配到的子目标、建议数量、进度调整、一句话摘要、标签。校验失败或没有 key 就把 `analysis_status` 标成 `failed` 或 `skipped`，不影响录入。
- 自动调整的边界见第 4 节第 4 条。
- 多模型咨询：`POST /api/decisions/:id/consult`，同一份上下文（决策内容、相关目标、`profile`、`principles`）发给所有配置的模型，要求每家返回上策/中策/下策、建议、风险，存进 `decision_opinions`。方法论里的做法是三家里取中间那个，但界面只负责并排展示，不替用户选。
- 本地 agent 做的深度复盘通过 MCP 写回，`source=agent`。MCP 提供按 `analysis_status` 筛选未处理记录的能力，让本地 agent 能补做。

## 12. 安全与隐私

- 单用户，但必须有鉴权。网页：密码登录，会话 cookie（httpOnly、SameSite=Lax、部署后加 Secure）。密码来自环境变量 `APP_PASSWORD`（存哈希或启动时哈希），没设置时服务启动失败，不要有默认密码。
- 登录接口做简单限速。
- 电脑端 token：随机 32 字节，只存哈希，可随时在设置页吊销。
- 部署必须在 HTTPS 反向代理之后（Caddy 即可）。本地开发用 http 没问题。
- 日记默认不进服务器端 LLM（第 4 节第 1 条）。
- `.env`、`config/llm.json`、`data/`（SQLite 文件）全部加入 `.gitignore`。
- 依赖用精确版本，不用范围；安装前核对包名。

## 13. 目录结构

```
life_sys/
  HANDOFF.md              本文件
  AGENTS.md               agent 的行为约定（第 16 节）
  CLAUDE.md               只写 `@AGENTS.md`
  README.md               启动、配置、部署说明
  .mcp.json               Claude Code 的项目级 MCP 配置
  .env.example
  package.json            bun workspaces
  tsconfig.base.json
  apps/
    server/               Hono API + 托管前端构建产物
      src/{index.ts, app.ts, auth.ts, db/, routes/, services/}
      drizzle/            迁移文件
    web/                  React + Vite
  packages/
    shared/               zod schema、类型、进度/象限计算
    mcp/                  stdio MCP server
  deploy/                 Dockerfile、docker-compose.yml、Caddyfile 示例
  docs/
    methodology.md
  data/                   SQLite（gitignored）
  config/                 llm.json（gitignored）
  字幕 - ….md             原始字幕，先不要移动
```

根目录的 `AGENTS.md` 要同时服务两种场景：用户日常使用生活管理 agent，和开发这个系统。写成两个清楚分开的章节。

## 14. 技术栈与版本

下面是 2026-10-26 用 `npm view` 查到的最新版本，安装时再核对一次，并固定为精确版本。

| 包 | 版本 |
|---|---|
| hono | 4.13.14 |
| drizzle-orm / drizzle-kit | 0.45.4 / 0.31.11 |
| zod | 4.6.7 |
| @modelcontextprotocol/sdk | 1.32.2（要求 zod ^3.25 或 ^4） |
| react / react-dom | 19.3.1 |
| react-router | 8.5.0（`npm view` 默认返回值；7.x 最新是 7.18.4，如果 8.x 有兼容问题就退回 7.18.4） |
| @tanstack/react-query | 5.104.5 |
| vite / @vitejs/plugin-react | 8.3.5 / 6.1.2 |
| tailwindcss / @tailwindcss/vite | 4.3.3 |
| typescript | 7.0.2（latest 标签；没有验证过它与上面这些工具的兼容性，不兼容就退到 6.x 或 5.x） |
| @types/bun | 1.4.4 |
| react-markdown | 10.1.0 |
| playwright-core | 1.64.1（只用于测试） |

SQLite 用 Bun 自带的 `bun:sqlite`，配 `drizzle-orm/bun-sqlite`。这是预期方案，还没有实际跑过。

## 15. 开发顺序与验收

按下面的顺序做，每一步都先跑通再往下走。

1. 骨架：bun workspaces、tsconfig、`.gitignore`、`git init`、`.env.example`。
2. `packages/shared`：zod schema、类型、进度/象限/连续打卡计算。单元测试覆盖三种子目标类型、加权平均、dropped 排除、habit 的窗口计算、象限的有效紧急度。
3. `apps/server`：schema 和迁移、鉴权（cookie 和 Bearer）、全部路由、粗分析和多模型咨询（LLM 部分用可注入的假实现做测试）。集成测试覆盖：未登录 401、token 绑定机器、`client_id` 去重、进度事件与撤销、日记不进 LLM 输入。
4. `packages/mcp`：全部工具。冒烟测试：用 MCP SDK 的客户端起一个子进程，调 `tools/list` 和 `get_overview`。另外用两个 token 模拟 A、B 两台电脑，A 写入带 `refs` 的笔记，B 读取时 `readable_here` 为 false 且文字有提示。
5. `apps/web`：按第 10 节做页面。用 Edge 加 playwright-core 在手机尺寸下实际走一遍：登录、建目标和子目标、录入记录、看到进度条变化、四象限拖动、写日记、建决策。
6. 文档和部署文件：`AGENTS.md`、`CLAUDE.md`、`.mcp.json`、README、Dockerfile、docker-compose、Caddyfile 示例。本机用 docker 构建一次镜像并跑起来验证。

完成标准：`bun test` 全过；类型检查通过；前端构建通过；上面的浏览器流程实际走通；Docker 镜像构建并启动成功。哪一项没能验证就在 README 里直说。

本地端口默认 8787（可通过环境变量改）。

## 16. AGENTS.md 里要写的 agent 行为约定

给生活管理 agent：

- 会话开始先调 `get_overview`，读 `profile` 和 `principles`，再回答。
- 回答里涉及目标时，以服务器上的数据为准，不凭记忆。
- 用户 @ 本机文件时直接读本机，不要把文件内容传到服务器。
- 有意义的对话结束时，或用户说"记一下 / 同步"，调 `save_agent_note`，写摘要，并带上被引用文件的 `refs`。
- 读到别的机器的 `refs` 时，说明读不到原文，只能依据摘要。
- 改进度必须用 `adjust_progress` 并写 `reason`。结构性改动（新增或删除目标、改权重）先问用户。
- 决策：先问清背景和选项，给出上中下三策和风险，把选择权留给用户；用户定了之后用 `resolve_decision` 记录，并约好复盘日期。
- 不要把日记内容写进 `save_agent_note` 的摘要，除非用户明确要求。
- 语气直接，不吹捧；用户的判断有问题就指出来。

给开发 agent：

- 本文件是需求来源；改动架构或数据模型时同步更新本文件。
- 进度、象限相关逻辑只放在 `packages/shared`。
- 不要提交 `.env`、token、`data/`、`config/llm.json`。

## 17. 还没验证的事

- `bun:sqlite` 加 drizzle 的迁移流程、Bun 下 Hono 托管静态文件的具体写法，都没实际跑过。
- Claude Code 的 `.mcp.json` 格式，以及 Codex 注册 MCP 的命令（`codex mcp add ...` 的参数）都没有验证。我只确认了 `codex mcp` 有 `add`、`list`、`get`、`remove` 子命令。请以两者的 `--help` 和官方文档为准，并把验证过的命令写进 README。
- TypeScript 7.0.2 与 Vite 8、Drizzle、Hono 的类型兼容性没有验证。
- 服务器端自动调整进度的幅度上限（第 4 节第 4 条）没有定具体数字，实现时取一个保守值（例如单次不超过目标总量的 20%），并写进 README。

## 18. 之后再做（不在第一版）

- 健康数据模块（可穿戴设备、饮食、睡眠），按方法论第二节的结构做。
- 周报、月报自动生成，以及用 Claude Code 的 hook 在会话开始时自动拉取总览。
- 电脑端离线写入队列。（手机端第二版已做。）
- 推送提醒。（Android 应用第二版已做，用的是 Expo / React Native，不是 Capacitor。）
- 语音录入。（图片投喂第二版已做。）
- 本地模型处理敏感内容。

## 19. 实现时的补充（第一版）

数据模型在第 6 节基础上增加：

- `goals.manual_progress`、`goals.sort_order`；大目标不存 `kind`。
- `log_entries.analysis`（JSON：summary、tags、matchedGoalId、suggestedAmount、model、error）。
- `machines.revoked_at`：吊销只清 token 哈希并记时间，保留行，历史记录的来源机器名不丢。同名机器重建时复用这一行、换新 token。
- `sessions`（会话 id 的 sha256 + 过期时间，30 天）、`settings`（键值，`journalToLlm` 默认 false）。

行为：

- API 契约以 `packages/shared/src/api.ts` 为准（含 `POST /api/goals/:id/adjust`、`GET/PATCH /api/settings`、`GET /api/providers`、`GET /api/export`）。
- 机器管理（`POST/DELETE /api/machines`）和 `PATCH /api/settings` 只允许网页会话，Bearer token 返回 403。另有命令行 `bun apps/server/src/cli.ts create-machine|list-machines|revoke-machine`。
- 撤销 currentValue 事件按差值反向调整，不覆盖之后的改动；其他字段恢复 before。删除记录会撤销它带来的全部事件。
- 服务器端自动调整（第 4 节第 4 条）：仅当记录没关联目标、模型匹配到累积型子目标时，自动加 `min(建议量, 目标总量 × 20%)`；习惯型、一次性只存建议，网页上点"关联"才生效。
- 习惯：父目标汇总用完成度，结束日 = `end_date`，否则用父目标的 `due_date`。没有结束日、父目标也没有截止日期的习惯不计入汇总。滚动窗口（无 `end_date` 时最近 30 天，周习惯为最近 5 个自然周；当前周期还没达标时不计入应达次数；每个周期最多计 `target_count` 次）只是遵守率，不参与汇总。
- 每日任务额外包含计划日期已过但没完成的一次性子目标（标 overdue）。
- MCP 额外提供 `update_log`（补做分析写回）、`get_decision`、`consult_models`。

## 20. 第二版：知识库、服务器端 agent、Android（2026-10-27）

设计和取舍见 `docs/plans/kb-mobile.md`，这里只记最终实现。

架构变化：

```
 网页 / PWA ──┐                         ┌── 电脑端 Claude Code / Codex（MCP，vault/ 本地克隆）
 Android 应用 ┤ HTTPS（cookie / Bearer）│
              ▼                         │
 apps/server ── REST + SSE 对话 ── 服务器端 agent（进程内复用 packages/mcp 的工具 + kb_* 工具）
      │                                   │
   SQLite（目标、记录、对话、消化任务）    └── /data/vault：life_vault 的克隆（git 同步，FTS5 索引）
```

- **知识库**是单独的私有仓库 `Idealist17/life_vault`，规则文件 `vault/AGENTS.md`（电脑端和服务器端 agent 共用）。服务器把它克隆到 `/data/vault`，用一把只给这个仓库、有写权限的 deploy key，每 `VAULT_SYNC_INTERVAL` 秒（默认 120）`pull --rebase` + push。读写和同步共用一把互斥锁。
- 路径安全（`services/kb-paths.ts`）：只接受 vault 相对路径，拒绝 `..`、反斜杠、点文件、`.git`；读要求 realpath 仍在 vault 内，写不允许路径上有符号链接。服务器只能写 `wiki/`（新建或覆盖）和 `raw/`（只能新建），移动只能把 `raw/inbox/` 下的文件移到 `raw/` 的其他子目录。
- 全文搜索：SQLite FTS5 trigram（中文可用），HEAD 变化时增量重建。
- **投喂**：`POST /api/kb/inbox`（JSON 或 multipart，文件 ≤10MB，md/txt/png/jpeg/webp）。原稿先存进 `raw/inbox/` 并提交，再建消化任务（`kb_jobs`）在后台跑。链接由服务器抓取，SSRF 防护见 `services/kb-fetch.ts`（只允许公网地址，重定向逐跳检查；DNS rebinding 没防，接口只对登录用户开放）。
- **消化**：`LLM_AGENT_DIGEST` 指定的模型（默认便宜的 deepseek），只拿 kb_* 工具，不能碰目标、日记、profile。按 `vault/AGENTS.md` 的 ingest 步骤写 `wiki/`，页面带 `by: server-agent`、`reviewed: false`，整个任务一次提交。服务重启时没跑完的任务标为失败，可以重试。
- **对话**：`POST /api/chat` 返回 SSE。`LLM_AGENT_CHAT` 指定的模型（默认 claude），工具是全部 MCP 工具（进程内调用，身份是机器 `server-agent`）加 kb_* 工具。`create_goal`、`update_goal`、`update_doc` 和改状态/权重的 `adjust_progress` 必须用户在界面上点同意（`needsConfirm`，`POST /api/chat/confirm`）。一轮在后台跑完并落库，客户端断开不影响。30 分钟没有新消息的对话自动结束并写 agent 笔记（每 5 分钟扫一次）。
- DeepSeek 思考模式带工具时必须把 `reasoning_content` 原样传回，否则 400。推理内容记在 `ChatBlock.reasoning`（只给服务器用，客户端不显示），发给 Anthropic 时丢掉。
- 提示注入：原稿和模型输出里的外站图片在网页和手机上都不自动加载，显示成链接，防止用图片 URL 把数据带出去。

数据模型增加：`kb_jobs`、`chat_conversations`、`chat_messages`（迁移 `0001_kb_chat.sql`）。契约在 `packages/shared/src/kb.ts`、`chat.ts`、`api.ts`。

客户端：

- 网页：知识库（目录树、搜索、`[[双链]]`、反链）、投喂、对话。手机宽度下底栏是 今日 / 目标 / 日记 / 对话 / 知识库 + 更多。
- `apps/mobile`：Expo SDK 58 + React Native 0.88，只做 Android。不在根 workspaces 里，有自己的 `bun.lock`。Bearer token 存 secure-store；系统分享菜单可以把文字、链接、单张图片投喂进来；记录、日记、投喂有离线队列（按 `clientId` 去重）。说明见 `apps/mobile/README.md`。

部署变化：镜像里加了 git、openssh-client 和 `packages/mcp`；compose 设 `VAULT_DIR=/data/vault`、`VAULT_REMOTE`、`VAULT_SSH_KEY`，私钥放 `deploy/secrets/vault_deploy_key`（gitignore）；nginx 对 `/api/chat` 关缓冲。
