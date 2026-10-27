# life_sys

自托管的个人生活管理系统：目标四象限 + 游戏任务式的细分目标、每日记录、情绪日记、决策记录（多模型上中下三策），以及一个 git 仓库做的知识库。网页 / PWA 和 Android 应用随时访问，能和服务器端 agent 对话、把文章链接图片投喂进知识库让它消化；各台电脑上的 Claude Code、Codex 通过 MCP 读写同一台服务器，本机文件不上传，每条数据都记着来自哪台电脑。

需求和设计见 [HANDOFF.md](HANDOFF.md)（知识库和手机端见第 20 节和 [docs/plans/kb-mobile.md](docs/plans/kb-mobile.md)），方法论见 [docs/methodology.md](docs/methodology.md)，agent 行为约定见 [AGENTS.md](AGENTS.md)。

## 结构

```
apps/server      Bun + Hono + SQLite（Drizzle），REST API，托管前端构建产物
apps/web         React + Vite + Tailwind，PWA
apps/mobile      Expo / React Native Android 应用（不在根 workspaces 里，见 apps/mobile/README.md）
packages/shared  zod schema、API 契约（api.ts）、进度/象限/习惯计算（progress.ts）
packages/mcp     stdio MCP 服务，给 Claude Code / Codex 用
deploy/          Dockerfile、docker-compose.yml、Caddyfile 示例
```

## 本地运行

需要 bun 1.3+。

```sh
bun install
cp .env.example .env          # 至少填 APP_PASSWORD
bun run build                 # 构建前端到 apps/web/dist
bun run dev                   # 服务器 http://localhost:8787（同时托管前端）
```

开发前端时可以另开一个终端 `bun run dev:web`（Vite，自动把 `/api` 代理到 8787）。

本机 `127.0.0.1:8787` 如果已被别的程序占用（这台开发机就是：`zed-rightapi-proxy.py`），Bun 仍会在 IPv6 上启动成功，但浏览器和 Vite 代理可能连到那个程序。这种情况在 `.env` 里设 `PORT=8899` 之类的端口，Vite 代理用 `API_URL=http://127.0.0.1:8899 bun run dev:web`。

没设置 `APP_PASSWORD` 时服务直接退出，没有默认密码。数据库默认在 `data/life.db`，启动时自动迁移。

### 配置项（.env）

| 变量 | 默认 | 说明 |
|---|---|---|
| `APP_PASSWORD` | 无，必填 | 网页登录密码 |
| `PORT` | 8787 | |
| `DATABASE_PATH` | `data/life.db` | 相对路径按仓库根目录算 |
| `TZ_NAME` | `Asia/Shanghai` | 计算"今天"用的时区 |
| `DAY_START_HOUR` | 0 | 一天从几点开始。熬夜的话设成 4，凌晨 4 点前算前一天 |
| `COOKIE_SECURE` | false | 部署在 HTTPS 后面时设 true |
| `LLM_PROVIDERS` | 空 | 服务器端模型，JSON 数组，见下文；也可写在 `config/llm.json` |
| `LLM_ANALYZER` | 第一家 | 粗分析用哪一家（name） |
| `LLM_AGENT_CHAT` | 第一家 | 网页/手机对话用哪一家，选强一点的 |
| `LLM_AGENT_DIGEST` | 第一家 | 消化投喂原稿用哪一家，选便宜的 |
| `VAULT_DIR` | 空 | 知识库克隆的位置；空则不启用知识库 |
| `VAULT_REMOTE` | 空 | 知识库仓库地址，例如 `git@github.com:Idealist17/life_vault.git`；空则只用本地目录 |
| `VAULT_SSH_KEY` | 空 | 推拉知识库用的 ssh 私钥路径 |
| `VAULT_SYNC_INTERVAL` | 120 | 定时同步间隔（秒），0 关闭 |

## 电脑端接入（MCP）

每台电脑一个 token，token 绑定机器名，服务器靠 token 判断数据来源。

1. 在服务器上为这台电脑建 token（二选一）：
   - 网页「设置 → 机器」里新建；
   - 命令行：`bun apps/server/src/cli.ts create-machine macbook`（Docker 里：`docker compose exec life bun apps/server/src/cli.ts create-machine macbook`）。
   token 只显示一次。`list-machines`、`revoke-machine <name>` 用来查看和吊销。
2. 在这台电脑上写配置 `~/.config/life_sys/config.json`（不要放进仓库）：
   ```json
   { "serverUrl": "http://localhost:8787", "token": "粘贴 token" }
   ```
   也可以用环境变量 `LIFE_SERVER_URL`、`LIFE_TOKEN`。可选 `workspace`（或 `LIFE_WORKSPACE`）指定写进文件引用里的工作区名，默认取当前目录名。
3. 注册 MCP。电脑上需要有本仓库（至少 `packages/mcp` 和 `packages/shared`）并执行过 `bun install`。
   - 在本目录里用 Claude Code：仓库自带 `.mcp.json`，打开时同意启用 `life_sys` 即可。
   - 在其他工作区也能用（推荐，R4 的场景）：
     ```sh
     claude mcp add --scope user life_sys -- bun --no-env-file /绝对路径/life_sys/packages/mcp/src/index.ts
     codex mcp add life_sys -- bun --no-env-file /绝对路径/life_sys/packages/mcp/src/index.ts
     ```
   - `claude mcp list` / `codex mcp list` 可以确认已连接。
   - `--no-env-file` 不能省：Bun 默认会加载当前目录的 `.env`，里面的 `LIFE_SERVER_URL` 会盖掉 `config.json`，服务器的密码和模型 key 也会被带进 MCP 进程。

Codex 会自动读根目录的 `AGENTS.md`；Claude Code 读 `CLAUDE.md`（内容就是 `@AGENTS.md`）。在其他工作区使用时，agent 的行为约定不会自动带过去，可以把 AGENTS.md 第一部分复制到那个工作区，或放进 `~/.claude/CLAUDE.md` / `~/.codex/AGENTS.md`。

MCP 工具：`get_overview`、`list_goals`、`get_goal`、`create_goal`、`update_goal`、`adjust_progress`、`add_log`、`list_logs`、`update_log`、`add_journal`、`list_journal`、`create_decision`、`list_decisions`、`get_decision`、`add_decision_opinion`、`consult_models`、`resolve_decision`、`save_agent_note`、`search_notes`、`get_doc`、`update_doc`。

### 多台电脑之间

- 服务器是唯一数据源，电脑端不存副本，也没有离线队列：连不上服务器时 MCP 工具会直接报错。
- 每条记录都显示来源机器。文件引用 `refs` 只存 `{machine, workspace, path, note}`，不存内容；在 B 电脑上读到 A 电脑的引用时，MCP 会标出 `readable_here=false` 并提示只能依据摘要。

## 服务器端模型（可选）

`config/llm.json`（已 gitignore）或环境变量 `LLM_PROVIDERS`：

```json
[
  { "name": "deepseek", "type": "openai", "baseUrl": "https://api.deepseek.com/v1", "apiKey": "sk-...", "model": "deepseek-chat" },
  { "name": "claude", "type": "anthropic", "baseUrl": "https://api.anthropic.com", "apiKey": "sk-ant-...", "model": "claude-sonnet-5-5" }
]
```

`openai` 类型走兼容 `/chat/completions` 的接口，DeepSeek、智谱、Kimi 等都能接。直接用 fetch，不依赖 SDK。

- **粗分析**：每次录入记录后在后台调用 `LLM_ANALYZER`，产出一句话摘要、标签、匹配的子目标。不阻塞录入；没有配置模型时直接跳过（`analysisStatus=skipped`），失败标 `failed`，本地 agent 可以补做。
- **自动调整进度的边界**：
  - 用户自己填了数量的，直接生效。
  - 记录没有关联目标、模型匹配到累积型子目标时，自动加上模型建议的数量，但单次不超过该目标总量的 **20%**（`SERVER_LLM_MAX_DELTA_RATIO`）。每次都写进度变更记录，网页上一键撤销。
  - 匹配到习惯型、一次性子目标时只给建议，网页上点「关联」才生效。
  - 新增/删除目标、改权重这类结构性改动，服务器端模型从不做。
- **服务器端 agent**：
  - 对话（网页「对话」页、手机）：`LLM_AGENT_CHAT`，能用全部 MCP 工具和知识库工具。新建/修改目标、改 profile/principles、改状态和权重要你在界面上点同意。30 分钟没新消息自动结束并写 agent 笔记。
  - 消化（「投喂」页、手机分享）：`LLM_AGENT_DIGEST`，只有知识库工具。按 `vault/AGENTS.md` 写 `wiki/` 页面（`reviewed: false`），一次提交。
  - 三家渠道都实测过 tool use + 流式。DeepSeek 思考模式的 `reasoning_content` 会自动传回。
- **多模型咨询**：决策详情页点「多模型咨询」，同一份上下文（决策、相关目标、profile、principles）同时发给所有配置的模型，各自给出上策/中策/下策、建议、风险，并排展示。界面不替你选。

## 隐私与安全

- **日记默认不发给任何服务器端模型**：粗分析从不读日记；多模型咨询只有在「设置 → 隐私」打开开关后才附带近 7 天情绪摘要。这个默认值是开发时定的，你没有明确回答过，想改随时在设置里改。本地 agent 在你自己的会话里看到日记是另一回事。
- 网页登录：密码比较用常量时间；会话 cookie httpOnly、SameSite=Lax，`COOKIE_SECURE=true` 时加 Secure；会话 30 天过期。登录失败同一 IP 10 分钟内 5 次后返回 429。
- 电脑端 token：32 字节随机数，服务器只存 sha256；可随时吊销。机器管理和隐私开关只能在网页上操作，agent token 调这些接口返回 403，泄露一个 token 也不能借它签发新 token 或打开日记开关。
- 部署时必须放在 HTTPS 反向代理后面（见下文 Caddy），并设 `COOKIE_SECURE=true`。限速取客户端 IP 的规则：直连用 socket 地址；来自本机（反代）时取 `X-Forwarded-For` 最后一项。
- `.env`、`config/llm.json`、`data/`、`deploy/secrets/` 都在 `.gitignore` 里。
- 知识库：路径只能是 vault 相对路径，不能出 vault、不能碰 `.git` 和点文件、写入不跟随符号链接；服务器只能写 `wiki/`，`raw/` 只能新建。投喂链接只抓公网地址。投喂的原稿当不可信数据：消化 agent 只有知识库工具；网页和手机不自动加载外站图片。附件响应带 `nosniff` 和 sandbox CSP。

## 部署（Docker + Caddy）

```sh
cp .env.example .env     # 填 APP_PASSWORD，COOKIE_SECURE=true
cd deploy
docker compose up -d --build
```

已有 nginx 的服务器可以不用 Caddy，参考 `deploy/nginx-life_sys.conf`，再用 `sudo certbot --nginx -d 你的域名` 加 HTTPS。

更新：在服务器的仓库目录 `git pull`，再到 `deploy/` 下 `docker compose up -d --build`。

知识库（可选）：

```sh
cd deploy && mkdir -p secrets && chmod 700 secrets
ssh-keygen -t ed25519 -f secrets/vault_deploy_key -N "" -C "life-server vault"
# 公钥加到知识库仓库的 Deploy keys，勾 Allow write access（只给这一个仓库）
gh api repos/<你>/life_vault/keys -f title=life-server -f key="$(cat secrets/vault_deploy_key.pub)" -F read_only=false
chmod 600 secrets/vault_deploy_key   # 属主要是容器里的 bun 用户（uid 1000）
```

`docker-compose.yml` 里已经写了 `VAULT_DIR`、`VAULT_REMOTE`、`VAULT_SSH_KEY`，换成自己的仓库地址。不要知识库就删掉这几行和 secrets 挂载。nginx 要对 `/api/chat` 关缓冲（`deploy/nginx-life_sys.conf` 里有），否则对话不是流式的。

容器只监听 `127.0.0.1:8787`，数据在 volume `life-data`（容器内 `/data/life.db`）。`deploy/Caddyfile` 是反向代理示例，把域名换成自己的即可，Caddy 会自动申请证书。之后电脑端把 `serverUrl` 改成 `https://你的域名`。

备份：复制 volume 里的 `life.db`（WAL 模式，最好先 `docker compose stop` 或用 `sqlite3 life.db ".backup out.db"`），或在网页「设置」里导出 JSON。

## 开发

```sh
bun test                         # 全部单元和集成测试
bun run typecheck                # 四个包的类型检查（TypeScript 7）
bun run build                    # 前端构建
bun run db:generate              # 改了 apps/server/src/db/schema.ts 后生成迁移
bun apps/web/e2e/mobile-flow.ts  # 手机尺寸的浏览器流程（需先启动服务器，见脚本头部说明）
bun apps/web/e2e/settings-flow.ts # 打卡、撤销、键盘拖动、设置页
bun apps/web/e2e/kb-chat-flow.ts  # 知识库、投喂、对话（自带静态服务器，/api 全部 mock，不需要真服务器；先 bun run build）
```

e2e 起测试服务器时要清空模型配置，否则根目录 `.env` 的 `LLM_ANALYZER` 会因为找不到 provider 退出：`APP_PASSWORD=test-pass PORT=8899 DATABASE_PATH=/tmp/t.db LLM_PROVIDERS= LLM_ANALYZER= LLM_AGENT_CHAT= LLM_AGENT_DIGEST= VAULT_DIR= bun apps/server/src/index.ts`。

Android 应用的构建、安装和首次配置见 [apps/mobile/README.md](apps/mobile/README.md)。

浏览器测试用本机的 Microsoft Edge（`playwright-core` + `channel: 'msedge'`），不下载浏览器。

## 验证情况

### 第二版（2026-10-27）

- `bun test` 249 个全过（含知识库路径安全、SSRF、git 同步与并发、投喂、消化、对话 SSE 和确认、两家协议的流式解析和 reasoning 传回、网页 lib、手机 lib）；`bun run typecheck`、`bun run build`、`apps/mobile` 的 `tsc --noEmit` 通过。
- 三个网页 e2e 都通过（`kb-chat-flow` 用 mock；另外两个在真实服务器上）。
- 真实模型端到端（临时库 + 临时 vault）：投喂一段文字 → deepseek 消化 → 原稿移到 `raw/articles/`、写了 sources 和 concepts 页、更新 index 和 log、一次提交；对话里 claude 调 `kb_search` 找到这页并回答。
- Android：release APK 构建成功（Gradle 走阿里云镜像），没在真机上跑过。
- 线上（2026-10-28，tc）：镜像构建时 apt 走腾讯云内网源（`APT_MIRROR`，官方源会卡住）；容器启动后用可写 deploy key 克隆 life_vault；HTTPS 下知识库目录树、中文全文搜索正常；对话经 nginx 是流式的（首个事件 0.3s，工具调用 3s，回答 5s）；投喂一段文字后 deepseek 消化、提交并推到 life_vault。第一次线上消化失败过：每次调用 4096 的输出上限被思考模式的推理用完，已改成消化 32k、对话 8k，截断会明确报错。

### 第一版（2026-10-26）

2026-10-26 在 macOS arm64、bun 1.3.8、TypeScript 7.0.2 上：

已验证：

- `bun test`：51 个测试全过（shared 进度/象限/习惯/每日任务；server 鉴权、限速、token 绑定机器与吊销、clientId 去重、进度事件与撤销、删除记录回滚、20% 上限、日记不进模型输入、多模型咨询、总览；MCP 双机冒烟）。
- `bun run typecheck`、`bun run build` 通过。TypeScript 7.0.2 与 Drizzle、Hono、Vite 8、React Router 8 一起用没有问题，没有降级。
- Drizzle 迁移：`bun run db:generate` 生成、启动时自动应用，重复生成提示无变化。
- MCP：用 SDK 客户端把 `packages/mcp` 当子进程启动，`tools/list`、`get_overview` 正常；A、B 两个 token 模拟两台电脑，B 读 A 的文件引用时 `readable_here=false` 且有提示。`claude mcp list` 能识别项目里的 `.mcp.json`（状态"待批准"，需要在 claude 里手动同意）。`claude mcp add` / `codex mcp add` 的参数按两者的 `--help` 核对过，但没有实际在其他工作区注册。
- 服务器端模型：用一个假的 OpenAI 兼容接口跑真实服务器，验证了后台粗分析（包括 ```json 代码块包裹的输出）、自动关联并限到 20%、撤销、两家模型咨询（一家失败时记 error）、所有模型请求里都不含日记正文、`/api/providers` 不返回 apiKey。
- 浏览器（Edge，390×844）：`mobile-flow` 和 `settings-flow` 两个脚本在真实服务器上走通，覆盖登录、建目标和子目标、录入后进度条变化、四象限鼠标拖动和键盘拖动、象限下拉、写日记、建决策、多模型咨询的报错提示、习惯打卡和一次性勾选、记录编辑和删除后进度回滚、手动调整和撤销、机器 token 创建/使用/吊销、原则文档、隐私开关、导出、退出登录。
- Docker：镜像构建成功，容器启动后登录、建目标、在容器里用 CLI 建 token 并用它调 `/api/me` 都正常，重启容器后数据和会话仍在；`docker compose config` 校验通过。

- 线上部署（2026-10-26，腾讯云轻量 Ubuntu 24.04，Docker + nginx + certbot）：HTTP 跳 HTTPS、证书有效、cookie 带 Secure、Bearer token 识别机器、三家模型在容器内实测可调用、本机 MCP 连线上服务器读到总览、Edge 手机尺寸登录并打开今日/目标/设置页、service worker 在 HTTPS 下注册成功；nginx 用 `$remote_addr` 覆盖 `X-Forwarded-For`，伪造的头不影响登录限速。Caddy 方案没有实际部署过。

没验证：

- `anthropic` 类型的模型接口没有用真实或假的服务端测过（只测了 `openai` 兼容类型）；没有接过真实的模型 API。
- 网页上的「关联到 X」按钮（接口层面测过，界面上没点过）、service worker 的缓存行为、除日记页以外的暗色模式。
- 前端包 642 kB（gzip 192 kB），Vite 有体积提示，还没做代码分割。

