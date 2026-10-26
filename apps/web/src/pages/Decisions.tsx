// 决策列表 + 新建
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { createDecisionInput, type DecisionStatus, type GoalNode } from "@life/shared";
import { api } from "../api.ts";
import { Badge, Button, Card, Empty, ErrorText, Field, Loading, MachineBadge, PageTitle, inputCls, type Tone } from "../components/ui.tsx";
import { DECISION_STATUS_LABELS, fmtDateTime } from "../lib/format.ts";
import { keys, useAllGoals, useToday } from "../lib/queries.ts";

export const DECISION_TONES: Record<DecisionStatus, Tone> = { open: "amber", decided: "indigo", reviewed: "green" };
type Filter = DecisionStatus | "all";

export function DecisionsPage() {
  const [status, setStatus] = useState<Filter>("open");
  const [creating, setCreating] = useState(false);
  const today = useToday();
  const list = useQuery({
    queryKey: [...keys.decisions, status],
    queryFn: () => api.decisions(status === "all" ? undefined : status),
  });

  return (
    <>
      <PageTitle sub="记录背景和选项，听听模型和 agent 的上中下三策，最后由你来定">决策</PageTitle>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="按状态筛选" className="flex flex-wrap gap-1">
          {(["open", "decided", "reviewed", "all"] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={`min-h-9 rounded-lg border px-3 text-sm font-medium ${
                status === s
                  ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-400 dark:text-slate-950"
                  : "border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
              }`}
            >
              {s === "all" ? "全部" : DECISION_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
        <Button variant="primary" className="ml-auto" aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
          {creating ? "收起" : "新建决策"}
        </Button>
      </div>

      {creating && <CreateDecisionForm onDone={() => setCreating(false)} />}

      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText error={list.error} />
      ) : list.data.length === 0 ? (
        <Empty>没有{status === "all" ? "" : DECISION_STATUS_LABELS[status]}的决策</Empty>
      ) : (
        <ul className="space-y-2" data-testid="decision-list">
          {list.data.map((d) => (
            <li key={d.id}>
              <Link
                to={`/decisions/${d.id}`}
                className="block rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-indigo-700"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{d.title}</span>
                  <Badge tone={DECISION_TONES[d.status]}>{DECISION_STATUS_LABELS[d.status]}</Badge>
                  {d.reviewAt && d.status === "decided" && d.reviewAt <= today && <Badge tone="red">该复盘了</Badge>}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span>{fmtDateTime(d.createdAt)}</span>
                  <MachineBadge name={d.machineName} />
                  {d.options.length > 0 && <span>{d.options.length} 个选项</span>}
                  {d.chosen && <span>选择：{d.chosen}</span>}
                  {d.reviewAt && <span>复盘日 {d.reviewAt}</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function GoalMultiSelect({
  goals,
  value,
  onChange,
}: {
  goals: GoalNode[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const parents = goals.filter((g) => g.status === "active" || value.includes(g.id));
  if (parents.length === 0) return <p className="text-sm text-slate-600 dark:text-slate-400">还没有目标</p>;
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">相关目标（可选）</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {parents.map((g) => (
          <label key={g.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-indigo-600"
              checked={value.includes(g.id)}
              onChange={(e) => onChange(e.target.checked ? [...value, g.id] : value.filter((v) => v !== g.id))}
            />
            {g.title}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export interface OptionDraft {
  title: string;
  detail: string;
}

export function OptionsEditor({ options, onChange }: { options: OptionDraft[]; onChange: (o: OptionDraft[]) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">选项</legend>
      {options.map((o, i) => (
        <div key={i} className="grid gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-[1fr_2fr_auto] dark:border-slate-700">
          <Field label={`选项 ${i + 1}`}>
            <input
              className={inputCls}
              value={o.title}
              onChange={(e) => onChange(options.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
            />
          </Field>
          <Field label={`选项 ${i + 1} 说明（可选）`}>
            <input
              className={inputCls}
              value={o.detail}
              onChange={(e) => onChange(options.map((x, j) => (j === i ? { ...x, detail: e.target.value } : x)))}
            />
          </Field>
          <Button
            size="sm"
            variant="ghost"
            className="self-end"
            aria-label={`删除选项 ${i + 1}`}
            onClick={() => onChange(options.filter((_, j) => j !== i))}
          >
            删除
          </Button>
        </div>
      ))}
      <Button size="sm" onClick={() => onChange([...options, { title: "", detail: "" }])}>
        添加选项
      </Button>
    </fieldset>
  );
}

function CreateDecisionForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const goals = useAllGoals();
  const [title, setTitle] = useState("");
  const [context, setContext] = useState("");
  const [options, setOptions] = useState<OptionDraft[]>([
    { title: "", detail: "" },
    { title: "", detail: "" },
  ]);
  const [goalIds, setGoalIds] = useState<string[]>([]);
  const [reviewAt, setReviewAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: api.createDecision,
    onSuccess: async (d) => {
      await qc.invalidateQueries({ queryKey: keys.decisions });
      await qc.invalidateQueries({ queryKey: keys.overview });
      onDone();
      navigate(`/decisions/${d.id}`);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = createDecisionInput.safeParse({
      title: title.trim(),
      context,
      options: options
        .filter((o) => o.title.trim())
        .map((o) => ({ title: o.title.trim(), ...(o.detail.trim() ? { detail: o.detail.trim() } : {}) })),
      goalIds,
      reviewAt: reviewAt || null,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.path[0] === "title" ? "请填写标题" : (parsed.error.issues[0]?.message ?? "输入有误"));
      return;
    }
    setFormError(null);
    create.mutate(parsed.data);
  }

  return (
    <Card className="mb-4">
      <form onSubmit={submit} className="space-y-3" aria-label="新建决策">
        <Field label="要决定什么">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="背景（支持 Markdown）" hint="现状、约束、你在意什么。会一起发给模型咨询">
          <textarea className={inputCls} rows={5} value={context} onChange={(e) => setContext(e.target.value)} />
        </Field>
        <OptionsEditor options={options} onChange={setOptions} />
        <GoalMultiSelect goals={goals.data ?? []} value={goalIds} onChange={setGoalIds} />
        <Field label="复盘日期（可选）" className="max-w-48">
          <input type="date" className={inputCls} value={reviewAt} onChange={(e) => setReviewAt(e.target.value)} />
        </Field>
        <ErrorText error={formError ?? create.error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={create.isPending}>
            创建
          </Button>
          <Button onClick={onDone}>取消</Button>
        </div>
      </form>
    </Card>
  );
}
