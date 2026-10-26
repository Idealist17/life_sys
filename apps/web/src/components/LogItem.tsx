// 一条记录：显示来源机器、分析状态和摘要，可编辑、删除、接受分析给出的目标关联
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { updateLogInput, type AnalysisStatus, type GoalNode, type LogEntry } from "@life/shared";
import { api } from "../api.ts";
import { ANALYSIS_LABELS, fmtNum, fmtTime, goalLabel, parseNum, type GoalRef } from "../lib/format.ts";
import { invalidateProgress } from "../lib/queries.ts";
import { GoalSelect } from "./GoalSelect.tsx";
import { Badge, Button, ErrorText, Field, MachineBadge, inputCls, type Tone } from "./ui.tsx";

const ANALYSIS_TONES: Record<AnalysisStatus, Tone> = {
  pending: "amber",
  done: "green",
  skipped: "slate",
  failed: "red",
};

export function LogItem({
  log,
  goalIndex,
  goals,
  showDate = false,
}: {
  log: LogEntry;
  goalIndex: Map<string, GoalRef>;
  goals: GoalNode[];
  showDate?: boolean;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const ref = log.goalId ? goalIndex.get(log.goalId) : undefined;
  const matched = log.analysis?.matchedGoalId ? goalIndex.get(log.analysis.matchedGoalId) : undefined;

  const link = useMutation({
    mutationFn: (goalId: string) => api.updateLog(log.id, { goalId }),
    onSuccess: () => invalidateProgress(qc),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteLog(log.id),
    onSuccess: () => invalidateProgress(qc),
  });

  function onDelete() {
    if (window.confirm(`删除这条记录？\n「${log.content}」\n它带来的进度变化也会一起撤销。`)) remove.mutate();
  }

  if (editing) {
    return <LogEditForm log={log} goals={goals} onDone={() => setEditing(false)} />;
  }

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
        <span>{showDate ? `${log.date} ${fmtTime(log.createdAt)}` : fmtTime(log.createdAt)}</span>
        <MachineBadge name={log.machineName} />
        {log.source === "agent" && <Badge tone="indigo">Agent</Badge>}
        <Badge tone={ANALYSIS_TONES[log.analysisStatus]} title="服务器端模型粗分析状态">
          {ANALYSIS_LABELS[log.analysisStatus]}
        </Badge>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-slate-900 dark:text-slate-100">{log.content}</p>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-700 dark:text-slate-300">
        {ref && <span>目标：{goalLabel(ref)}</span>}
        {log.amount !== null && (
          <span>
            数量：{fmtNum(log.amount)}
            {ref?.goal.unit ? ` ${ref.goal.unit}` : ""}
          </span>
        )}
        {log.minutes !== null && <span>用时：{log.minutes} 分钟</span>}
      </div>
      {log.analysis?.summary && (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          <span className="font-medium">分析：</span>
          {log.analysis.summary}
          {log.analysis.tags.length > 0 && ` · ${log.analysis.tags.join("、")}`}
        </p>
      )}
      {log.analysis?.error && (
        <p className="mt-1 text-sm text-rose-700 dark:text-rose-300">分析出错：{log.analysis.error}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {matched && !log.goalId && (
          <Button size="sm" variant="primary" disabled={link.isPending} onClick={() => link.mutate(matched.goal.id)}>
            关联到「{goalLabel(matched)}」
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`编辑记录：${log.content}`}>
          编辑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-rose-700 dark:text-rose-300"
          disabled={remove.isPending}
          onClick={onDelete}
          aria-label={`删除记录：${log.content}`}
        >
          删除
        </Button>
      </div>
      <ErrorText error={link.error ?? remove.error} />
    </li>
  );
}

function LogEditForm({ log, goals, onDone }: { log: LogEntry; goals: GoalNode[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [content, setContent] = useState(log.content);
  const [goalId, setGoalId] = useState(log.goalId ?? "");
  const [amount, setAmount] = useState(log.amount === null ? "" : String(log.amount));
  const [minutes, setMinutes] = useState(log.minutes === null ? "" : String(log.minutes));
  const [date, setDate] = useState(log.date);
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (input: Parameters<typeof api.updateLog>[1]) => api.updateLog(log.id, input),
    onSuccess: async () => {
      await invalidateProgress(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const a = parseNum(amount);
    const m = parseNum(minutes);
    if (a === undefined || m === undefined) {
      setFormError("数量和用时必须是数字");
      return;
    }
    const parsed = updateLogInput.safeParse({ content, goalId: goalId || null, amount: a, minutes: m, date });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "输入有误");
      return;
    }
    setFormError(null);
    save.mutate(parsed.data);
  }

  return (
    <li className="rounded-xl border-2 border-indigo-300 bg-white p-3 dark:border-indigo-700 dark:bg-slate-900">
      <form onSubmit={submit} className="space-y-3" aria-label="编辑记录">
        <Field label="做了什么">
          <textarea className={inputCls} rows={2} value={content} onChange={(e) => setContent(e.target.value)} />
        </Field>
        <Field label="细分目标">
          <GoalSelect goals={goals} value={goalId} onChange={setGoalId} keepId={log.goalId} />
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="数量">
            <input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="用时（分钟）">
            <input className={inputCls} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </Field>
          <Field label="日期">
            <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <ErrorText error={formError ?? save.error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" size="sm" disabled={save.isPending}>
            保存
          </Button>
          <Button size="sm" onClick={onDone}>
            取消
          </Button>
        </div>
      </form>
    </li>
  );
}
