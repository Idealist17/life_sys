// 共享的 react-query 键和失效策略
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "../api.ts";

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
};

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
