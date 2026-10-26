// 今日：每日任务、快速录入、今日记录、情绪快速打分
import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { createLogInput, type DailyTask, type GoalNode } from "@life/shared";
import { api } from "../api.ts";
import { GoalSelect } from "../components/GoalSelect.tsx";
import { LogItem } from "../components/LogItem.tsx";
import { Badge, Button, Card, Empty, ErrorText, Field, Loading, PageTitle, Section, inputCls } from "../components/ui.tsx";
import { PERIOD_LABELS, indexGoals, parseNum } from "../lib/format.ts";
import { invalidateJournal, invalidateProgress, keys } from "../lib/queries.ts";

export function TodayPage() {
  const overview = useQuery({
    queryKey: keys.overview,
    queryFn: api.overview,
    // 有记录还在后台分析时，定时刷新拿结果
    refetchInterval: (q) => (q.state.data?.todayLogs.some((l) => l.analysisStatus === "pending") ? 5000 : false),
  });
  const goalIndex = useMemo(() => indexGoals(overview.data?.goals), [overview.data?.goals]);

  if (overview.isPending) return <Loading />;
  if (overview.isError) return <ErrorText error={overview.error} />;
  const o = overview.data;

  return (
    <>
      <PageTitle
        sub={
          o.unanalyzedLogs > 0
            ? `有 ${o.unanalyzedLogs} 条记录还没分析，本地 agent 可以补做`
            : undefined
        }
      >
        今日 <span className="text-base font-normal text-slate-600 dark:text-slate-400">{o.me.today}</span>
      </PageTitle>

      <Section title="每日任务" id="tasks">
        <TaskList tasks={o.todayTasks} />
      </Section>

      <Section title="心情" id="mood">
        <MoodQuick today={o.me.today} />
      </Section>

      <Section title="快速录入" id="entry">
        <QuickEntry goals={o.goals} today={o.me.today} />
      </Section>

      <Section title={`今日记录（${o.todayLogs.length}）`} id="logs">
        {o.todayLogs.length === 0 ? (
          <Empty>今天还没有记录</Empty>
        ) : (
          <ul className="space-y-2" data-testid="today-logs">
            {o.todayLogs.map((l) => (
              <LogItem key={l.id} log={l} goalIndex={goalIndex} goals={o.goals} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function TaskList({ tasks }: { tasks: DailyTask[] }) {
  if (tasks.length === 0) {
    return (
      <Empty>
        今天没有任务。到 <Link className="text-indigo-700 underline dark:text-indigo-300" to="/goals">目标</Link>{" "}
        里添加习惯型或带计划日期的一次性细分目标。
      </Empty>
    );
  }
  return (
    <ul className="space-y-2">
      {tasks.map((t) => (
        <TaskItem key={t.goalId} task={t} />
      ))}
    </ul>
  );
}

function TaskItem({ task }: { task: DailyTask }) {
  const qc = useQueryClient();
  // 一次性任务点了就先显示勾上；失败再退回
  const [optimistic, setOptimistic] = useState(false);
  const check = useMutation({
    mutationFn: () =>
      api.createLog({
        goalId: task.goalId,
        amount: 1,
        content: task.kind === "habit" ? `打卡：${task.title}` : `完成：${task.title}`,
      }),
    onSuccess: () => invalidateProgress(qc),
    onError: () => setOptimistic(false),
  });

  const target = task.targetCount ?? 1;
  return (
    <li
      data-testid="task"
      data-done={task.done ? "true" : "false"}
      className={`flex items-center gap-3 rounded-xl border p-3 ${
        task.done
          ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40"
          : "border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
      }`}
    >
      {task.kind === "one_time" ? (
        <input
          type="checkbox"
          id={`task-${task.goalId}`}
          className="size-6 shrink-0 accent-emerald-600"
          checked={task.done || optimistic}
          disabled={task.done || check.isPending}
          onChange={() => {
            setOptimistic(true);
            check.mutate();
          }}
        />
      ) : null}
      <div className="min-w-0 flex-1">
        {task.kind === "one_time" ? (
          <label htmlFor={`task-${task.goalId}`} className="font-medium">
            {task.title}
          </label>
        ) : (
          <p className="font-medium">{task.title}</p>
        )}
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
          <span>{task.parentTitle}</span>
          {task.kind === "habit" && task.period && (
            <span>
              {PERIOD_LABELS[task.period].current} {task.doneCount}/{target}
            </span>
          )}
          {task.overdue && <Badge tone="red">已逾期（计划 {task.plannedDate}）</Badge>}
        </p>
        <ErrorText error={check.error} />
      </div>
      {task.kind === "habit" && (
        <Button
          size="sm"
          variant={task.done ? "secondary" : "primary"}
          disabled={check.isPending}
          onClick={() => check.mutate()}
          aria-label={`打卡：${task.title}`}
        >
          {task.done ? "再打一次" : "打卡"}
        </Button>
      )}
    </li>
  );
}

function QuickEntry({ goals, today }: { goals: GoalNode[]; today: string }) {
  const qc = useQueryClient();
  const [goalId, setGoalId] = useState("");
  const [content, setContent] = useState("");
  const [amount, setAmount] = useState("");
  const [minutes, setMinutes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const goal = useMemo(() => indexGoals(goals).get(goalId)?.goal, [goals, goalId]);

  const create = useMutation({
    mutationFn: api.createLog,
    onSuccess: async () => {
      setContent("");
      setAmount("");
      setMinutes("");
      await invalidateProgress(qc);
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
    const parsed = createLogInput.safeParse({
      date: today,
      goalId: goalId || null,
      content: content.trim(),
      amount: a,
      minutes: m,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setFormError(issue?.path[0] === "content" ? "请写下做了什么" : (issue?.message ?? "输入有误"));
      return;
    }
    setFormError(null);
    create.mutate(parsed.data);
  }

  const amountLabel = goal?.kind === "cumulative" && goal.unit ? `数量（${goal.unit}）` : "数量";
  const amountHint =
    goal?.kind === "cumulative"
      ? `当前 ${goal.currentValue}/${goal.targetValue ?? "?"}${goal.unit ? ` ${goal.unit}` : ""}，填本次增加的量`
      : goal?.kind === "one_time"
        ? "一次性目标填 1 表示完成"
        : goal?.kind === "habit"
          ? "习惯打卡次数，不填按 1 次算"
          : "不选目标时可留空，服务器会尝试自动匹配";

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3" aria-label="快速录入">
        <Field label="细分目标（可选）">
          <GoalSelect goals={goals} value={goalId} onChange={setGoalId} />
        </Field>
        <Field label="做了什么">
          <textarea
            className={inputCls}
            rows={2}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="例如：读完第三章，做了笔记"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={amountLabel} hint={amountHint}>
            <input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="用时（分钟）">
            <input className={inputCls} inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </Field>
        </div>
        <ErrorText error={formError ?? create.error} />
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? "保存中…" : "记录"}
        </Button>
      </form>
    </Card>
  );
}

function MoodQuick({ today }: { today: string }) {
  const qc = useQueryClient();
  const todays = useQuery({
    queryKey: [...keys.journal, { from: today, to: today }],
    queryFn: () => api.journal({ from: today, to: today, limit: 50 }),
  });
  // 今天已有日记时改最新那条的心情，否则新建一条
  const latest = todays.data
    ?.slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

  const save = useMutation({
    mutationFn: (mood: number) =>
      latest ? api.updateJournal(latest.id, { mood }) : api.createJournal({ date: today, mood }),
    onSuccess: () => invalidateJournal(qc),
  });

  const current = save.isPending ? save.variables : latest?.mood;

  return (
    <Card>
      <fieldset>
        <legend className="mb-2 text-sm text-slate-700 dark:text-slate-300">
          {latest ? `今天心情 ${latest.mood} 分，点别的分数可修改` : "给今天的心情打个分（1-10）"}
        </legend>
        <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={current === n}
              aria-label={`心情 ${n} 分`}
              disabled={save.isPending || todays.isPending}
              onClick={() => save.mutate(n)}
              className={`min-h-11 rounded-lg border text-base font-semibold tabular-nums transition-colors ${
                current === n
                  ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-400 dark:text-slate-950"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              }`}
            >
              {n}
            </button>
          ))}
        </div>
      </fieldset>
      <ErrorText error={save.error ?? todays.error} />
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
        想多写几句？去 <Link className="text-indigo-700 underline dark:text-indigo-300" to="/journal">日记</Link>。
      </p>
    </Card>
  );
}
