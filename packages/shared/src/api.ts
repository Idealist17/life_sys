// REST 路由契约（全部在 /api 下）。服务器实现、网页和 MCP 客户端都以这里为准。
//
// 鉴权：网页用 cookie 会话（登录后机器记为 "web"），电脑端用 Authorization: Bearer <token>。
// 除 POST /api/auth/login 和 GET /api/health 外，未鉴权一律 401 { error }。
// 校验失败 400 { error, details }；找不到 404；冲突 409。
// 所有带 clientId 的创建接口：同一 clientId 再次提交时直接返回已有记录（200，而不是 201）。
//
// 方法 路径                                  输入                       输出
// GET    /api/health                          -                          { ok: true }
// POST   /api/auth/login                      loginInput                 { ok: true }（Set-Cookie）
// POST   /api/auth/logout                     -                          { ok: true }
// GET    /api/me                              -                          Me
// GET    /api/machines                        -                          Machine[]
// POST   /api/machines                        createMachineInput         CreateMachineResult（201）
// DELETE /api/machines/:id                    -                          { ok: true }（吊销，不能删 web）
// GET    /api/goals?status=                   -                          GoalNode[]
// POST   /api/goals                           createGoalInput            GoalView（201）
// GET    /api/goals/:id                       -                          GoalDetail
// PATCH  /api/goals/:id                       updateGoalInput            GoalView
// DELETE /api/goals/:id                       -                          { ok: true }（连同子目标）
// POST   /api/goals/:id/adjust                adjustProgressInput        { goal: GoalView, event: ProgressEvent }
// GET    /api/goals/:id/progress-events       -                          ProgressEvent[]（含子目标的）
// POST   /api/progress-events/:id/revert      -                          { goal: GoalView, event: ProgressEvent }
// GET    /api/logs?date&from&to&goalId&analysisStatus&limit             LogEntry[]
// POST   /api/logs                            createLogInput             LogEntry（201）
// PATCH  /api/logs/:id                        updateLogInput             LogEntry
// DELETE /api/logs/:id                        -                          { ok: true }（同时撤销它带来的进度变化）
// GET    /api/journal?from&to&limit           -                          JournalEntry[]
// POST   /api/journal                         journalInput               JournalEntry（201）
// PATCH  /api/journal/:id                     updateJournalInput         JournalEntry
// DELETE /api/journal/:id                     -                          { ok: true }
// GET    /api/decisions?status&limit          -                          Decision[]
// POST   /api/decisions                       createDecisionInput        Decision（201）
// GET    /api/decisions/:id                   -                          DecisionDetail
// PATCH  /api/decisions/:id                   updateDecisionInput        Decision（status 变 decided 时自动写 decidedAt）
// POST   /api/decisions/:id/opinions          opinionInput               DecisionOpinion（201）
// POST   /api/decisions/:id/consult           consultInput               DecisionOpinion[]（每家一条，失败的 content.error 有值）
// GET    /api/notes?q&machine&goalId&limit    -                          AgentNote[]
// POST   /api/notes                           noteInput                  AgentNote（201）
// GET    /api/docs/:key                       -                          Doc
// PUT    /api/docs/:key                       docInput                   Doc
// GET    /api/settings                        -                          Settings
// PATCH  /api/settings                        settingsInput              Settings
// GET    /api/providers                       -                          ProviderStatus[]（不含 apiKey）
// GET    /api/overview                        -                          Overview
// GET    /api/export                          -                          ExportData（JSON 下载）

import type { Goal, GoalView, LogEntry, ProgressEvent } from "./schemas.ts";

export interface GoalDetail {
  goal: GoalView;
  /** 细分目标时为它的大目标；大目标时为 null */
  parent: GoalView | null;
  /** 大目标时为带进度的子目标；细分目标时为空数组 */
  children: GoalView[];
  /** 该目标及其子目标的记录，新的在前，最多 200 条 */
  logs: LogEntry[];
  /** 该目标及其子目标的进度事件，新的在前 */
  events: ProgressEvent[];
}

export interface ExportData {
  exportedAt: string;
  version: 1;
  goals: Goal[];
  [table: string]: unknown;
}
