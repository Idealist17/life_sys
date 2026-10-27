# 方案：网页知识库 + 服务器端 agent + 手机 app

状态：已确认（2026-10-27），阶段 0 已完成。

用户的决定：
- 手机是 Android；形态选 C：React Native（Expo），原生应用，界面重写。
- 服务器消化的页面直接写进 `wiki/`，带 `by: server-agent`、`reviewed: false`。
- 模型：对话用好的（`LLM_AGENT_CHAT`，默认 claude），消化用便宜的（`LLM_AGENT_DIGEST`，默认 deepseek）。
- 已验证：deepseek / codex / claude 三家渠道都支持 tool use 和 SSE 流式（2026-10-27 实测）。

## 0. 要解决的三件事

1. 网页上能浏览知识库（`vault/`，私有仓库 `Idealist17/life_vault`）。
2. 手机上能把内容丢进知识库，服务器把它「消化」成 wiki 页。
3. 手机上能和人生 agent 对话：它遵守和电脑端一样的规则，读得到 profile、principles、目标、知识库。

## 1. 总体架构

```
 Mac / 其他电脑                     服务器 tc（docker）                      手机
 ┌──────────────┐  git pull/push  ┌───────────────────────────────┐  HTTPS  ┌──────────┐
 │ vault/ 克隆   │◄──── GitHub ───►│ /data/vault  （life_vault 克隆）│◄────────│ app      │
 │ Obsidian      │  life_vault     │   kb 服务：读、搜、写、提交、推送  │         │ 浏览/投喂 │
 │ Claude Code   │                 │ agent 运行时：tool use 循环       │         │ 对话/打卡 │
 │  └ MCP ──────────── REST ──────►│   工具 = 现有 MCP 工具 + kb 工具  │         └──────────┘
 └──────────────┘                  │ SQLite：目标、记录…、任务、对话   │
                                   └───────────────────────────────┘
```

两份数据，各有唯一来源：
- 结构化数据（目标、记录、日记、决策、笔记、profile、principles）：服务器 SQLite，不变。
- 知识库：git 仓库 `life_vault`。服务器持有一份克隆，和电脑一样通过 GitHub 同步。

## 2. 规则文件：一份，三处都读

现在人生 agent 的规则写在 life_sys 的 `AGENTS.md` 里，只有本机 agent 能读到。改成：

- 新建 `vault/AGENTS.md`：放「生活管理 agent」整节 + 知识库规则（从 life_sys `AGENTS.md` 搬过去）。
- life_sys 的 `AGENTS.md` 第一节缩成一句：「生活管理规则见 `vault/AGENTS.md`」；`CLAUDE.md` 加 `@vault/AGENTS.md`，Claude Code 开场自动加载。
- 服务器端 agent 每次对话把 `vault/AGENTS.md` 拼进 system prompt。

这样改一处，电脑上的 Claude Code / Codex 和手机上的 agent 同时生效。规则进了 git，也有历史可查。

服务器端 agent 的 system prompt 组成：
1. 一段固定的运行环境说明（「你运行在服务器上，通过手机和用户对话；没有本机文件；可用工具如下」）。
2. `vault/AGENTS.md`。
3. `get_overview` 的输出（已含 profile、principles、目标、今日任务、近 7 天情绪、未决决策、最近笔记）。
4. `wiki/index.md`。

## 3. 服务器：知识库服务（kb）

### 3.1 git 同步
- 服务器上克隆 `life_vault` 到 docker 卷 `/data/vault`，用一把**有写权限**的 deploy key（只给这个仓库）。
- 读：每 2 分钟 `git pull --rebase`；网页手动「同步」按钮立即拉一次。
- 写：所有写操作走一个进程内互斥锁，顺序是 pull → 写文件 → commit → push；push 被拒就重新 pull --rebase 再推，最多 3 次，仍失败就把任务标为失败并保留本地提交，下次同步再推。
- 提交作者用 `life-server <noreply@life.nebu1a.cloud>`，提交信息和 `log.md` 前缀一致：`ingest | 标题`。
- 冲突几率：只有你一个人，电脑端会话开头 pull、结束 push，冲突会很少。真冲突时服务器不自动解决，任务报错，交给电脑端处理。

### 3.2 安全边界
- 所有路径先 `normalize`，必须落在 `/data/vault` 内，拒绝 `..`、绝对路径、`.git/`、符号链接。
- 写权限分层：`raw/` 只能新建，不能覆盖或删除；`wiki/` 可新建和修改；其余目录（plans、career、finance）服务器端只读。
- 投喂的内容是不可信数据。消化任务里的 agent **只拿 kb 读写工具**，拿不到 `add_log`、`adjust_progress`、`update_doc` 这类工具，防止文章里藏的指令去改你的目标。
- 用 URL 投喂时服务器去抓网页：只允许 http/https，拒绝内网和回环地址（防 SSRF），大小上限 5MB，超时 20 秒。

### 3.3 搜索
- SQLite FTS5，分词器用 `trigram`（中文不分词也能搜，3 个字以上）；1–2 个字的查询回落到 `LIKE`。
- 索引是派生数据：每次 pull 后按变更文件增量更新，启动时全量重建。

### 3.4 新增 API（写进 `packages/shared/src/api.ts`）

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/api/kb/tree` | 目录树（路径、标题、类型、更新时间） |
| GET | `/api/kb/file?path=` | 单个文件：frontmatter、正文、出链、反链 |
| GET | `/api/kb/asset?path=` | 图片等附件（需鉴权） |
| GET | `/api/kb/search?q=&limit=` | 全文搜索，返回片段 |
| POST | `/api/kb/sync` | 立即 pull |
| POST | `/api/kb/inbox` | 投喂：multipart，`text` / `url` / `file`（图片、md、pdf），`digest: boolean`，`clientId` 去重 → `KbJob`（201） |
| GET | `/api/kb/jobs?status=&limit=` | 消化任务列表 |
| GET | `/api/kb/jobs/:id` | 任务详情：状态、改动了哪些文件、错误 |

### 3.5 消化（ingest）任务
1. 投喂：原文存成 `raw/inbox/YYYY-MM-DD-<slug>.md`（图片存 `raw/assets/`），frontmatter 记来源（手机 / 网页）、原 URL、时间。先提交一次，原稿不会因为后面失败而丢。
2. 如果 `digest=true`，入队一个 `kb_jobs`。后台跑服务器端 agent（第 4 节），只给 kb 工具，按 `vault/AGENTS.md` 里的 ingest 规则：把原稿移到 `raw/` 合适的子目录、写 `wiki/sources/` 摘要页、新建或更新概念页、更新 `index.md`、追加 `log.md`。
3. 服务器写的页面 frontmatter 带 `by: server-agent`、`reviewed: false`。电脑端 agent 或你看过后改成 `true`。这是给你的提示，不阻止任何东西。
4. 完成后一次 commit + push，任务记下改动的文件列表；手机和网页上能看到结果，点进去就是新页面。

## 4. 服务器：agent 运行时

### 4.1 复用现有 MCP 工具
现有 21 个 MCP 工具（`packages/mcp/src/server.ts`）通过 REST 调服务器，输出是整理好的中文文本。服务器端 agent 直接复用它们：

- 进程内起一个 `createMcpServer(api)`，用 MCP SDK 的 `InMemoryTransport` 连上；`api` 是 `createClient` 的实例，只是把 `fetch` 换成 `app.fetch`（不走网络），token 用一个专门的机器身份 `server-agent`。
- 再加一组 kb 工具：`kb_search`、`kb_read`、`kb_write`（受 3.2 的权限约束）、`kb_list`。这组工具放在 `packages/mcp`，电脑端没 clone vault 时也能用。
- 工具列表转成 Anthropic / OpenAI 的 tool 定义。这样工具只有一份实现，MCP 和服务器端 agent 不会各写一套。

### 4.2 模型调用
- `apps/server/src/services/llm.ts` 现在只有「一问一答 + 返回 JSON」。新增 tool use 循环 + 流式输出：Anthropic Messages API（`tools`、`stream: true`），OpenAI chat completions 作为备选。
- 模型在 `config/llm.json` 里加一个 `agent` 字段指定（例如 Claude Sonnet 5.5，消化任务可以用更便宜的）。
- 第 0 阶段先验证：rightapi 的 Claude 渠道是否支持 tool use 和 SSE 流式。不支持就换 OpenAI 兼容渠道跑 agent。
- 每轮最多 20 次工具调用，单次对话设 token 上限，防止失控烧钱。

### 4.3 对话
- 新表 `chat_conversations`、`chat_messages`（存模型消息原文，含工具调用和结果）。
- `POST /api/chat`：`{ conversationId?, message, clientId }`，返回 SSE 流（文本增量、工具调用开始/结束、完成）。
- `GET /api/chat/conversations`、`GET /api/chat/conversations/:id`。
- 结构性改动（新建目标、改权重、改 profile）照 `AGENTS.md` 规则先问你。手机界面把这类工具调用显示成卡片，你点「同意」才执行（服务器端对这几个工具做强制确认，不只靠模型自觉）。
- 对话结束（你点「结束」或 30 分钟无消息）时自动调 `save_agent_note`，电脑端 agent 能接上。
- nginx 要关掉 `/api/chat` 的缓冲（`proxy_buffering off`），否则流式输出会卡住。

## 5. 网页

- 新页面「知识库」：左侧目录树（wiki 在上、raw 在下），右侧 markdown 渲染。`[[双链]]` 解析成内部链接，页尾显示反链。顶部搜索框。手机宽度下目录树收成抽屉。
- 新页面「投喂」：粘贴文字或链接、选图片，勾选「立即消化」，下面列出最近的消化任务和状态。
- 新页面「对话」：和服务器端 agent 聊天，显示工具调用卡片和确认按钮。
- 渲染：已有 `react-markdown`，加 `remark-gfm` 和一个自写的 wikilink 插件。

## 6. 手机 app

### 6.1 要做的功能
| 功能 | 说明 | 依赖 |
| :--- | :--- | :--- |
| 今日 | 每日任务、打卡、快速记录 | 现有网页 |
| 投喂 | 系统分享菜单里选「人生系统」，文字、链接、图片直接进 `/api/kb/inbox` | 原生分享扩展 |
| 知识库 | 浏览、搜索 | 第 5 节 |
| 对话 | 和人生 agent 聊 | 第 4 节 |
| 提醒 | 训练日、花呗/房租到期 | 推送（后做） |

### 6.2 形态：Expo（React Native），Android

- 新目录 `apps/mobile`，Expo SDK（managed workflow + `expo-dev-client`），TypeScript，`expo-router`。
- 复用 `@life/shared` 的类型、zod schema、`progress.ts`、`kb.ts` 的 wikilink 解析。不复用网页组件。
- 鉴权：手机用机器 token（网页设置里新建机器 `android`），存 `expo-secure-store`，所有请求带 `Authorization: Bearer`。首次启动填服务器地址和 token。
- 分享菜单：Android 的 `ACTION_SEND` intent filter（文字、链接、图片），用 `expo-share-intent` 一类的 config plugin；收到后弹投喂页，确认后调 `/api/kb/inbox`。
- 对话流式：RN 的 fetch 不支持读取流，用 `react-native-sse` 或 `expo/fetch`（支持 ReadableStream）读 SSE。
- 离线：投喂和快速记录先存本地队列（带 clientId），联网后补发；服务器按 clientId 去重。
- 打包：`eas build --local` 或 `npx expo run:android` 出 APK，`adb install` 装到手机。不上应用商店。
- 本机已有 Android SDK（`~/Library/Android/sdk`）、JDK 17、adb。

## 7. 执行：分阶段、分 agent

原则：先定接口契约（串行，我做），再按文件归属并行，每个 agent 只改自己的目录，用独立 git worktree，避免互相踩。

### 阶段 0：契约与验证（我做，串行）
- `api.ts` 和 `schemas.ts` 加上第 3.4、4.3 节的路由和类型；drizzle 迁移加 `kb_jobs`、`chat_conversations`、`chat_messages`。
- 规则文件搬家（第 2 节）。
- 验证 rightapi Claude 的 tool use 和流式。
- 服务器上配好 life_vault 的写权限 deploy key（会问你一次再操作）。

### 阶段 1：并行（4 个 agent）
| agent | 负责 | 只改这些目录 |
| :--- | :--- | :--- |
| kb-server | 3.1–3.5：git 同步、路径安全、FTS、kb 路由、投喂和任务队列（消化逻辑先调一个接口，阶段 2 接上） | `apps/server/src/services/kb*`、`routes/kb.ts`、对应测试 |
| agent-runtime | 4.1–4.3：tool use + 流式 LLM、MCP 进程内桥接、kb 工具、对话路由、确认机制 | `apps/server/src/services/agent*`、`llm.ts`、`routes/chat.ts`、`packages/mcp` |
| web | 第 5 节三个页面，对着契约和 mock 数据开发 | `apps/web` |
| mobile | 6.2：Expo 应用（今日、投喂、知识库、对话、设置）+ 分享 intent | `apps/mobile` |

### 阶段 2：集成（我做）
- 消化任务接上 agent 运行时；网页对接真接口；跑 `bun test`、`bun run typecheck`、`bun run build`、`bun apps/web/e2e/mobile-flow.ts`。
- 一个独立的 review agent 只看 diff，重点查路径穿越、SSRF、提示注入、git 并发。

### 阶段 3：部署（我做，部署前问你）
- Dockerfile 加 `git`、`openssh-client`；compose 加 vault 卷和 deploy key 挂载；nginx 关 SSE 缓冲。
- 更新 `HANDOFF.md`、README。
- 打 APK，`adb install` 装到你手机。

## 8. 决定

见文件开头。
