// 共享的 react-query 键和失效策略
import { keepPreviousData, useQuery, type QueryClient } from "@tanstack/react-query";
import type { KbJob } from "@life/shared";
import { ApiError, api } from "../api.ts";

export const keys = {
  me: ["me"] as const,
  overview: ["overview"] as const,
  goals: (status?: string) => (status ? (["goals", status] as const) : (["goals"] as const)),
  goal: (id?: string) => (id ? (["goal", id] as const) : (["goal"] as const)),
  logs: ["logs"] as const,
  journal: ["journal"] as const,
  decisions: ["decisions"] as const,
  decision: (id?: string) => (id ? (["decision", id] as const) : (["decision"] as const)),
  notes: ["notes"] as const,
  doc: (key: string) => ["doc", key] as const,
  settings: ["settings"] as const,
  providers: ["providers"] as const,
  machines: ["machines"] as const,
  kbTree: ["kb", "tree"] as const,
  kbFile: (path?: string) => (path ? (["kb", "file", path] as const) : (["kb", "file"] as const)),
  kbSearch: (q: string) => ["kb", "search", q] as const,
  kbJobs: ["kbJobs"] as const,
  conversations: ["chat", "list"] as const,
  conversation: (id?: string) => (id ? (["chat", "detail", id] as const) : (["chat", "detail"] as const)),
};

/** 知识库或模型没配置（503）、功能还没上线（501）：不重试，直接给出提示 */
export function isUnavailable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 503 || err.status === 501);
}

const noRetryWhenUnavailable = (count: number, err: unknown) =>
  !isUnavailable(err) && !(err instanceof ApiError && err.status > 0 && err.status < 500) && count < 2;

/** 目标、记录、进度相关的改动后调用，让所有进度条刷新 */
export function invalidateProgress(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.overview }),
    qc.invalidateQueries({ queryKey: keys.goals() }),
    qc.invalidateQueries({ queryKey: keys.goal() }),
    qc.invalidateQueries({ queryKey: keys.logs }),
  ]);
}

export function invalidateJournal(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.journal }),
    qc.invalidateQueries({ queryKey: keys.overview }),
  ]);
}

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: api.me, staleTime: 60_000 });
}

/** 服务器口径的"今天"（按配置时区和一天分界算出）；未加载时退回本机日期 */
export function useToday(): string {
  const me = useMe();
  return me.data?.today ?? new Date().toLocaleDateString("en-CA");
}

/** 全部目标（任何状态），用于下拉框和显示目标名 */
export function useAllGoals() {
  return useQuery({ queryKey: keys.goals("all"), queryFn: () => api.goals() });
}

// ---------- 知识库 ----------

export function useKbTree() {
  return useQuery({ queryKey: keys.kbTree, queryFn: api.kbTree, staleTime: 60_000, retry: noRetryWhenUnavailable });
}

export function useKbFile(path: string | null) {
  return useQuery({
    queryKey: keys.kbFile(path ?? ""),
    queryFn: () => api.kbFile(path!),
    enabled: !!path,
    retry: noRetryWhenUnavailable,
  });
}

export function useKbSearch(q: string) {
  return useQuery({
    queryKey: keys.kbSearch(q),
    queryFn: () => api.kbSearch(q),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
    retry: noRetryWhenUnavailable,
  });
}

const isActiveJob = (j: KbJob) => j.status === "queued" || j.status === "running";

/** 有排队或进行中的任务时每 3 秒轮询一次 */
export function useKbJobs() {
  return useQuery({
    queryKey: keys.kbJobs,
    queryFn: () => api.kbJobs({ limit: 50 }),
    retry: noRetryWhenUnavailable,
    refetchInterval: (q) => (q.state.data?.some(isActiveJob) ? 3000 : false),
  });
}

/** 知识库内容变了（同步、消化完成）后调用 */
export function invalidateKb(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: ["kb"] });
}

// ---------- 对话 ----------

export function useConversations() {
  return useQuery({ queryKey: keys.conversations, queryFn: () => api.conversations(), retry: noRetryWhenUnavailable });
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: keys.conversation(id ?? ""),
    queryFn: () => api.conversation(id!),
    enabled: !!id,
    retry: noRetryWhenUnavailable,
  });
}
