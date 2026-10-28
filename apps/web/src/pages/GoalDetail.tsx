// 目标详情：细分目标（任务系统）、记录时间线、进度变更历史（可撤销）、编辑
import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import {
  QUADRANT_LABELS,
  adjustProgressInput,
  createGoalInput,
  updateGoalInput,
  type GoalDetail,
  type GoalStatus,
  type GoalView,
  type HabitPeriod,
  type ProgressEvent,
  type SubgoalKind,
} from "@life/shared";
import { api } from "../api.ts";
import { LogItem } from "../components/LogItem.tsx";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  ErrorText,
  Field,
  Loading,
  MachineBadge,
  Markdown,
  PageTitle,
  ProgressBar,
  Section,
  inputCls,
  type Tone,
} from "../components/ui.tsx";
import {
  EVENT_SOURCE_LABELS,
  FIELD_LABELS,
  GOAL_STATUS_LABELS,
  KIND_LABELS,
  PERIOD_LABELS,
  dueText,
  fmtDateTime,
  fmtEventValue,
  fmtNum,
  parseNum,
  pct,
  type GoalRef,
} from "../lib/format.ts";
import { invalidateProgress, keys, useAllGoals, useToday } from "../lib/queries.ts";

const KIND_TONES: Record<SubgoalKind, Tone> = { one_time: "sky", cumulative: "indigo", habit: "green" };
const STATUSES: GoalStatus[] = ["active", "paused", "done", "dropped"];

function firstIssue(err: { issues: { message: string }[] }): string {
  return err.issues[0]?.message ?? "输入有误";
}

export function GoalDetailPage() {
  const { id = "" } = useParams();
  const detail = useQuery({ queryKey: keys.goal(id), queryFn: () => api.goal(id) });
  const allGoals = useAllGoals();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const today = useToday();

  const goalIndex = useMemo(() => {
    const m = new Map<string, GoalRef>();
    const d = detail.data;
    if (!d) return m;
    const parent = d.parent ? { ...d.parent, children: [] } : null;
    m.set(d.goal.id, { goal: d.goal, parent });
    const self = { ...d.goal, children: d.children };
    for (const c of d.children) m.set(c.id, { goal: c, parent: self });
    return m;
  }, [detail.data]);

  if (detail.isPending) return <Loading />;
  if (detail.isError) return <ErrorText error={detail.error} />;
  const d = detail.data;
  const g = d.goal;
  const isSub = !!d.parent;

  return (
    <>
      <nav aria-label="面包屑" className="mb-2 text-sm">
        <Link to="/goals" className="text-indigo-700 underline dark:text-indigo-300">
          目标
        </Link>
        {d.parent && (
          <>
            {" / "}
            <Link to={`/goals/${d.parent.id}`} className="text-indigo-700 underline dark:text-indigo-300">
              {d.parent.title}
            </Link>
          </>
        )}
      </nav>
      <PageTitle>{g.title}</PageTitle>

      <Card className="mb-6">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          <Badge tone="indigo">
            {g.quadrant} {QUADRANT_LABELS[g.quadrant].title}
          </Badge>
          <Badge>{GOAL_STATUS_LABELS[g.status]}</Badge>
          {g.dueDate && (
            <span className="text-slate-700 dark:text-slate-300">
              截止 {g.dueDate}（{dueText(g.dueDate, today)}）
            </span>
          )}
        </div>
        <ProgressBar value={g.progress} label={`${g.title} 总进度`} testId="goal-progress" />
        {!isSub && (
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            {d.children.length > 0
              ? "总进度 = 能计入的细分目标按权重加权平均。习惯算完成度：用结束日，没有就用本目标的截止日期；都没有则不计入。全都计不进时用手动进度。"
              : "没有细分目标，使用手动进度"}
          </p>
        )}
        {g.description && (
          <div className="mt-3">
            <Markdown>{g.description}</Markdown>
          </div>
        )}
        {!isSub && (
          <div className="mt-3">
            <Button size="sm" aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
              {editing ? "收起编辑" : "编辑目标"}
            </Button>
          </div>
        )}
        {editing && !isSub && <EditParentForm detail={d} onDone={() => setEditing(false)} />}
      </Card>

      {isSub ? (
        <Section title="细分目标" id="subgoal">
          <ul>
            <SubgoalItem goal={g} />
          </ul>
        </Section>
      ) : (
        <Section
          title={`细分目标（${d.children.length}）`}
          id="subgoals"
          actions={
            <Button size="sm" variant="primary" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
              {adding ? "收起" : "添加细分目标"}
            </Button>
          }
        >
          {adding && <SubgoalForm parentId={g.id} onDone={() => setAdding(false)} />}
          {d.children.length === 0 ? (
            !adding && <Empty>还没有细分目标。拆成一次性、累积或习惯任务，进度会自动算。</Empty>
          ) : (
            <ul className="space-y-2" data-testid="subgoal-list">
              {d.children.map((c) => (
                <SubgoalItem key={c.id} goal={c} />
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section title={`记录（${d.logs.length}）`} id="logs">
        {d.logs.length === 0 ? (
          <Empty>还没有记录</Empty>
        ) : (
          <ul className="space-y-2">
            {d.logs.map((l) => (
              <LogItem key={l.id} log={l} goalIndex={goalIndex} goals={allGoals.data ?? []} showDate />
            ))}
          </ul>
        )}
      </Section>

      <Section title="进度变更历史" id="events">
        <EventList events={d.events} goalIndex={goalIndex} />
      </Section>

      <DangerZone goal={g} parentId={d.parent?.id ?? null} />
    </>
  );
}

// ---------- 编辑大目标 ----------

function EditParentForm({ detail, onDone }: { detail: GoalDetail; onDone: () => void }) {
  const g = detail.goal;
  const qc = useQueryClient();
  const [title, setTitle] = useState(g.title);
  const [description, setDescription] = useState(g.description);
  const [important, setImportant] = useState(g.important);
  const [urgent, setUrgent] = useState(g.urgent);
  const [dueDate, setDueDate] = useState(g.dueDate ?? "");
  const [status, setStatus] = useState<GoalStatus>(g.status);
  const [manual, setManual] = useState(String(pct(g.manualProgress)));
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const noChildren = detail.children.length === 0;

  const save = useMutation({
    mutationFn: (input: Parameters<typeof api.updateGoal>[1]) => api.updateGoal(g.id, input),
    onSuccess: async () => {
      await invalidateProgress(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const input: Record<string, unknown> = {
      title: title.trim(),
      description,
      important,
      urgent,
      dueDate: dueDate || null,
      status,
    };
    if (noChildren) {
      const m = parseNum(manual);
      if (m === undefined || m === null || m < 0 || m > 100) {
        setFormError("手动进度应为 0-100 的数字");
        return;
      }
      if (Math.round(m) !== pct(g.manualProgress)) input.manualProgress = m / 100;
    }
    if (reason.trim()) input.reason = reason.trim();
    const parsed = updateGoalInput.safeParse(input);
    if (!parsed.success) {
      setFormError(firstIssue(parsed.error));
      return;
    }
    setFormError(null);
    save.mutate(parsed.data);
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="编辑目标">
      <Field label="标题">
        <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="描述（支持 Markdown）">
        <textarea className={inputCls} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-x-6">
        <Checkbox label="重要" checked={important} onChange={setImportant} />
        <Checkbox label="紧急" checked={urgent} onChange={setUrgent} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="截止日期" hint="距截止 7 天内会自动算紧急">
          <input type="date" className={inputCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        <Field label="状态">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as GoalStatus)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {GOAL_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {noChildren && (
        <Field label="手动进度（%）" hint="只在没有细分目标时使用">
          <input className={inputCls} inputMode="numeric" value={manual} onChange={(e) => setManual(e.target.value)} />
        </Field>
      )}
      <Field label="修改理由（可选，会写进进度历史）">
        <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorText error={formError ?? save.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={save.isPending}>
          保存
        </Button>
        <Button onClick={onDone}>取消</Button>
      </div>
    </form>
  );
}

// ---------- 细分目标 ----------

function SubgoalItem({ goal }: { goal: GoalView }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"none" | "edit" | "adjust">("none");

  const setStatus = useMutation({
    mutationFn: ({ status, reason }: { status: GoalStatus; reason: string }) =>
      api.adjustGoal(goal.id, { field: "status", value: status, reason }),
    onSuccess: () => invalidateProgress(qc),
  });

  const kind = goal.kind;
  const dropped = goal.status === "dropped";

  return (
    <li
      className={`rounded-xl border bg-white p-3 dark:bg-slate-900 ${
        goal.status === "done"
          ? "border-emerald-300 dark:border-emerald-800"
          : dropped
            ? "border-dashed border-slate-300 opacity-70 dark:border-slate-700"
            : "border-slate-200 dark:border-slate-700"
      }`}
      data-testid="subgoal"
    >
      <div className="flex flex-wrap items-center gap-2">
        {kind && <Badge tone={KIND_TONES[kind]}>{KIND_LABELS[kind]}</Badge>}
        <span className={`font-semibold ${dropped ? "line-through" : ""}`}>{goal.title}</span>
        {goal.status !== "active" && <Badge>{GOAL_STATUS_LABELS[goal.status]}</Badge>}
        <span className="ml-auto text-xs text-slate-600 dark:text-slate-400">权重 {fmtNum(goal.weight)}</span>
      </div>

      <div className="mt-2">
        {kind === "habit" && (
          <p className="mb-1 text-xs text-slate-600 dark:text-slate-400">完成度</p>
        )}
        <ProgressBar
          value={goal.progress}
          label={kind === "habit" ? `${goal.title} 完成度` : `${goal.title} 进度`}
        />
      </div>

      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700 dark:text-slate-300">
        {kind === "cumulative" && (
          <span>
            {fmtNum(goal.currentValue)} / {fmtNum(goal.targetValue)} {goal.unit ?? ""}
          </span>
        )}
        {kind === "habit" && goal.habit && goal.period && (
          <>
            <span title="连续达标">
              <span aria-hidden="true">🔥</span> 连续 {goal.habit.streak} {PERIOD_LABELS[goal.period].unit}
            </span>
            <span>
              {PERIOD_LABELS[goal.period].current} {goal.habit.currentPeriodCount}/{goal.targetCount ?? 1}
              {goal.habit.currentPeriodDone && " ✓"}
            </span>
            <span className="text-xs text-slate-600 dark:text-slate-400" title="滚动窗口内的打卡遵守率，不计入总进度">
              {PERIOD_LABELS[goal.period].every} {goal.targetCount} 次 · 遵守率 {pct(goal.habit.adherence)}%（{goal.habit.achieved}/{goal.habit.expected}）
            </span>
          </>
        )}
        {kind === "one_time" && (
          <span>{goal.plannedDate ? `计划 ${goal.plannedDate}` : "未设计划日期"}</span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" aria-label={`编辑细分目标：${goal.title}`} onClick={() => setMode(mode === "edit" ? "none" : "edit")}>
          编辑
        </Button>
        {kind === "cumulative" && !dropped && (
          <Button size="sm" variant="ghost" aria-label={`调整进度：${goal.title}`} onClick={() => setMode(mode === "adjust" ? "none" : "adjust")}>
            调整进度
          </Button>
        )}
        {kind === "one_time" && !dropped && (
          <Button
            size="sm"
            variant="ghost"
            disabled={setStatus.isPending}
            onClick={() =>
              setStatus.mutate(
                goal.status === "done"
                  ? { status: "active", reason: "网页上标记为未完成" }
                  : { status: "done", reason: "网页上标记完成" },
              )
            }
          >
            {goal.status === "done" ? "标记未完成" : "标记完成"}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className={dropped ? "" : "text-rose-700 dark:text-rose-300"}
          disabled={setStatus.isPending}
          aria-label={dropped ? `恢复细分目标：${goal.title}` : `放弃细分目标：${goal.title}`}
          onClick={() => {
            if (dropped) setStatus.mutate({ status: "active", reason: "网页上恢复" });
            else if (window.confirm(`放弃「${goal.title}」？放弃后不计入大目标进度，可以随时恢复。`)) {
              setStatus.mutate({ status: "dropped", reason: "网页上放弃" });
            }
          }}
        >
          {dropped ? "恢复" : "放弃"}
        </Button>
      </div>
      <ErrorText error={setStatus.error} />

      {mode === "edit" && <SubgoalForm parentId={goal.parentId ?? ""} goal={goal} onDone={() => setMode("none")} />}
      {mode === "adjust" && <AdjustForm goal={goal} onDone={() => setMode("none")} />}
    </li>
  );
}

function SubgoalForm({ parentId, goal, onDone }: { parentId: string; goal?: GoalView; onDone: () => void }) {
  const qc = useQueryClient();
  const today = useToday();
  const editing = !!goal;
  const [kind, setKind] = useState<SubgoalKind>(goal?.kind ?? "cumulative");
  const [title, setTitle] = useState(goal?.title ?? "");
  const [weight, setWeight] = useState(String(goal?.weight ?? 1));
  const [targetValue, setTargetValue] = useState(goal?.targetValue ? String(goal.targetValue) : "");
  const [unit, setUnit] = useState(goal?.unit ?? "");
  const [currentValue, setCurrentValue] = useState("");
  const [targetCount, setTargetCount] = useState(String(goal?.targetCount ?? 1));
  const [period, setPeriod] = useState<HabitPeriod>(goal?.period ?? "day");
  const [startDate, setStartDate] = useState(goal?.startDate ?? today);
  const [endDate, setEndDate] = useState(goal?.endDate ?? "");
  const [plannedDate, setPlannedDate] = useState(goal?.plannedDate ?? "");
  const [status, setStatus] = useState<GoalStatus>(goal?.status ?? "active");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (input: Record<string, unknown>) => {
      if (goal) return api.updateGoal(goal.id, input);
      return api.createGoal(input as Parameters<typeof api.createGoal>[0]);
    },
    onSuccess: async () => {
      await invalidateProgress(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const w = parseNum(weight);
    if (w === undefined || w === null) {
      setFormError("权重必须是数字");
      return;
    }
    const input: Record<string, unknown> = { title: title.trim(), weight: w };
    if (kind === "cumulative") {
      const t = parseNum(targetValue);
      if (!t || t <= 0) {
        setFormError("累积型需要大于 0 的目标数量");
        return;
      }
      input.targetValue = t;
      input.unit = unit.trim() || null;
      if (!editing) {
        const c = parseNum(currentValue);
        if (c === undefined) {
          setFormError("初始数量必须是数字");
          return;
        }
        if (c !== null) input.currentValue = c;
      }
    } else if (kind === "habit") {
      const n = parseNum(targetCount);
      if (!n || n <= 0 || !Number.isInteger(n)) {
        setFormError("习惯型需要正整数的每期次数");
        return;
      }
      input.targetCount = n;
      input.period = period;
      input.startDate = startDate || null;
      input.endDate = endDate || null;
    } else {
      input.plannedDate = plannedDate || null;
    }

    let parsed;
    if (editing) {
      input.status = status;
      if (reason.trim()) input.reason = reason.trim();
      parsed = updateGoalInput.safeParse(input);
    } else {
      parsed = createGoalInput.safeParse({ ...input, parentId, kind });
    }
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setFormError(issue?.path[0] === "title" ? "请填写标题" : (issue?.message ?? "输入有误"));
      return;
    }
    setFormError(null);
    save.mutate(parsed.data);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 dark:border-indigo-900 dark:bg-indigo-950/30"
      aria-label={editing ? "编辑细分目标" : "添加细分目标"}
    >
      {editing ? (
        <p className="text-sm text-slate-700 dark:text-slate-300">类型：{KIND_LABELS[kind]}（创建后不能改）</p>
      ) : (
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">类型</legend>
          <div className="flex flex-wrap gap-4">
            {(
              [
                ["cumulative", "累积型", "例如读 300 页"],
                ["habit", "习惯型", "例如每天跑步"],
                ["one_time", "一次性", "例如提交申请"],
              ] as const
            ).map(([k, label, hint]) => (
              <label key={k} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="kind"
                  className="size-4 accent-indigo-600"
                  checked={kind === k}
                  onChange={() => setKind(k)}
                />
                <span>
                  {label} <span className="text-xs text-slate-600 dark:text-slate-400">{hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field label="细分目标标题">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="权重">
          <input className={inputCls} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
        </Field>
      </div>

      {kind === "cumulative" && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="目标数量">
            <input className={inputCls} inputMode="decimal" value={targetValue} onChange={(e) => setTargetValue(e.target.value)} />
          </Field>
          <Field label="单位">
            <input className={inputCls} value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="页、公里、小时" />
          </Field>
          {!editing && (
            <Field label="已完成（可选）">
              <input className={inputCls} inputMode="decimal" value={currentValue} onChange={(e) => setCurrentValue(e.target.value)} />
            </Field>
          )}
        </div>
      )}

      {kind === "habit" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="周期">
            <select className={inputCls} value={period} onChange={(e) => setPeriod(e.target.value as HabitPeriod)}>
              <option value="day">每天</option>
              <option value="week">每周</option>
            </select>
          </Field>
          <Field label="每期次数">
            <input className={inputCls} inputMode="numeric" value={targetCount} onChange={(e) => setTargetCount(e.target.value)} />
          </Field>
          <Field label="开始日期">
            <input type="date" className={inputCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </Field>
          <Field label="结束日期（可选）" hint="不填时按最近 30 天计算达成率">
            <input type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>
      )}

      {kind === "one_time" && (
        <Field label="计划日期（可选）" hint="设了日期，当天会出现在今日任务里">
          <input type="date" className={inputCls} value={plannedDate} onChange={(e) => setPlannedDate(e.target.value)} />
        </Field>
      )}

      {editing && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="状态">
            <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as GoalStatus)}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {GOAL_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="修改理由（可选）">
            <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
      )}

      <ErrorText error={formError ?? save.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={save.isPending}>
          {editing ? "保存" : "添加"}
        </Button>
        <Button size="sm" onClick={onDone}>
          取消
        </Button>
      </div>
    </form>
  );
}

function AdjustForm({ goal, onDone }: { goal: GoalView; onDone: () => void }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"delta" | "value">("delta");
  const [num, setNum] = useState("");
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const adjust = useMutation({
    mutationFn: (input: Parameters<typeof api.adjustGoal>[1]) => api.adjustGoal(goal.id, input),
    onSuccess: async () => {
      await invalidateProgress(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const n = parseNum(num);
    if (n === undefined || n === null) {
      setFormError("请填写数字");
      return;
    }
    const parsed = adjustProgressInput.safeParse({
      field: "currentValue",
      ...(mode === "delta" ? { delta: n } : { value: n }),
      reason: reason.trim(),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues.some((i) => i.path[0] === "reason") ? "请写明调整理由" : firstIssue(parsed.error));
      return;
    }
    setFormError(null);
    adjust.mutate(parsed.data);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-900 dark:bg-amber-950/30"
      aria-label={`调整「${goal.title}」的进度`}
    >
      <p className="text-sm text-slate-700 dark:text-slate-300">
        当前 {fmtNum(goal.currentValue)} / {fmtNum(goal.targetValue)} {goal.unit ?? ""}。每次调整都会记入进度历史，可撤销。
      </p>
      <fieldset className="flex gap-4">
        <legend className="sr-only">调整方式</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name={`adj-${goal.id}`} className="accent-indigo-600" checked={mode === "delta"} onChange={() => setMode("delta")} />
          增减
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name={`adj-${goal.id}`} className="accent-indigo-600" checked={mode === "value"} onChange={() => setMode("value")} />
          直接设为
        </label>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field label={mode === "delta" ? "增减量（负数为减少）" : "设为"}>
          <input className={inputCls} inputMode="decimal" value={num} onChange={(e) => setNum(e.target.value)} />
        </Field>
        <Field label="理由（必填）">
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
      <ErrorText error={formError ?? adjust.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={adjust.isPending}>
          确认调整
        </Button>
        <Button size="sm" onClick={onDone}>
          取消
        </Button>
      </div>
    </form>
  );
}

// ---------- 进度事件 ----------

function EventList({ events, goalIndex }: { events: ProgressEvent[]; goalIndex: Map<string, GoalRef> }) {
  const qc = useQueryClient();
  const revert = useMutation({
    mutationFn: api.revertEvent,
    onSuccess: () => invalidateProgress(qc),
  });

  if (events.length === 0) return <Empty>还没有进度变更</Empty>;
  return (
    <>
      <ErrorText error={revert.error} />
      <ol className="space-y-2">
        {events.map((ev) => {
          const goalTitle = goalIndex.get(ev.goalId)?.goal.title ?? "已删除的目标";
          const change = `${FIELD_LABELS[ev.field]} ${fmtEventValue(ev.field, ev.before)} → ${fmtEventValue(ev.field, ev.after)}`;
          return (
            <li
              key={ev.id}
              className={`rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900 ${
                ev.revertedAt ? "opacity-60" : ""
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <span>{fmtDateTime(ev.createdAt)}</span>
                <Badge tone={ev.source === "server_llm" ? "amber" : ev.source === "agent" ? "indigo" : "slate"}>
                  {EVENT_SOURCE_LABELS[ev.source]}
                </Badge>
                <MachineBadge name={ev.machineName} />
                {ev.logEntryId && <span>来自一条记录</span>}
              </div>
              <p className={`mt-1 ${ev.revertedAt ? "line-through" : ""}`}>
                <span className="font-medium">{goalTitle}</span>：{change}
              </p>
              {ev.reason && <p className="text-sm text-slate-600 dark:text-slate-400">理由：{ev.reason}</p>}
              {ev.revertedAt ? (
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">已于 {fmtDateTime(ev.revertedAt)} 撤销</p>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1"
                  disabled={revert.isPending}
                  aria-label={`撤销：${goalTitle} ${change}`}
                  onClick={() => revert.mutate(ev.id)}
                >
                  撤销
                </Button>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

// ---------- 删除 ----------

function DangerZone({ goal, parentId }: { goal: GoalView; parentId: string | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api.deleteGoal(goal.id),
    onSuccess: async () => {
      navigate(parentId ? `/goals/${parentId}` : "/goals", { replace: true });
      await invalidateProgress(qc);
    },
  });
  return (
    <Section title="删除" id="danger">
      <p className="mb-2 text-sm text-slate-600 dark:text-slate-400">
        删除{parentId ? "这个细分目标" : "目标会连同全部细分目标一起删除"}，不能恢复。只想停下来的话，改成“暂停”或“放弃”。
      </p>
      <Button
        variant="danger"
        disabled={remove.isPending}
        onClick={() => {
          if (window.confirm(`确定删除「${goal.title}」？此操作不能恢复。`)) remove.mutate();
        }}
      >
        删除「{goal.title}」
      </Button>
      <ErrorText error={remove.error} />
    </Section>
  );
}
