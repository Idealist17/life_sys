// 决策详情：背景、各来源的上中下三策并排展示、多模型咨询、我的意见、做决定、复盘
// 界面只负责展示，从不替用户选。
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { opinionInput, updateDecisionInput, type DecisionDetail, type DecisionOpinion } from "@life/shared";
import { api } from "../api.ts";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorText,
  Field,
  Loading,
  MachineBadge,
  Markdown,
  PageTitle,
  Section,
  inputCls,
} from "../components/ui.tsx";
import { DECISION_STATUS_LABELS, OPINION_SOURCE_LABELS, fmtDateTime, indexGoals } from "../lib/format.ts";
import { keys, useAllGoals, useToday } from "../lib/queries.ts";
import { DECISION_TONES, GoalMultiSelect, OptionsEditor, type OptionDraft } from "./Decisions.tsx";

function invalidateDecision(qc: ReturnType<typeof useQueryClient>, id: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.decision(id) }),
    qc.invalidateQueries({ queryKey: keys.decisions }),
    qc.invalidateQueries({ queryKey: keys.overview }),
  ]);
}

export function DecisionDetailPage() {
  const { id = "" } = useParams();
  const detail = useQuery({ queryKey: keys.decision(id), queryFn: () => api.decision(id) });
  const goals = useAllGoals();
  const today = useToday();
  const [editing, setEditing] = useState(false);

  if (detail.isPending) return <Loading />;
  if (detail.isError) return <ErrorText error={detail.error} />;
  const d = detail.data;
  const goalIndex = indexGoals(goals.data);

  return (
    <>
      <nav aria-label="面包屑" className="mb-2 text-sm">
        <Link to="/decisions" className="text-indigo-700 underline dark:text-indigo-300">
          决策
        </Link>
      </nav>
      <PageTitle>
        {d.title} <Badge tone={DECISION_TONES[d.status]}>{DECISION_STATUS_LABELS[d.status]}</Badge>
      </PageTitle>

      <Card className="mb-6">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
          <span>{fmtDateTime(d.createdAt)}</span>
          <MachineBadge name={d.machineName} />
          {d.reviewAt && <span>复盘日 {d.reviewAt}</span>}
          {d.reviewAt && d.status === "decided" && d.reviewAt <= today && <Badge tone="red">该复盘了</Badge>}
        </div>
        {d.context ? <Markdown>{d.context}</Markdown> : <p className="text-sm text-slate-600 dark:text-slate-400">没有写背景</p>}
        {d.options.length > 0 && (
          <>
            <h3 className="mt-4 mb-1 font-semibold">选项</h3>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {d.options.map((o, i) => (
                <li key={i}>
                  <span className="font-medium">{o.title}</span>
                  {o.detail && <span className="text-slate-600 dark:text-slate-400"> — {o.detail}</span>}
                </li>
              ))}
            </ol>
          </>
        )}
        {d.goalIds.length > 0 && (
          <p className="mt-3 flex flex-wrap gap-2 text-sm">
            相关目标：
            {d.goalIds.map((gid) => (
              <Link key={gid} to={`/goals/${gid}`} className="text-indigo-700 underline dark:text-indigo-300">
                {goalIndex.get(gid)?.goal.title ?? "已删除的目标"}
              </Link>
            ))}
          </p>
        )}
        <Button size="sm" className="mt-3" aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
          {editing ? "收起编辑" : "编辑背景和选项"}
        </Button>
        {editing && <EditDecisionForm decision={d} onDone={() => setEditing(false)} />}
      </Card>

      <Section title={`各方意见（${d.opinions.length}）`} id="opinions" actions={<ConsultButton id={d.id} />}>
        <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">
          并排对照各家的上中下三策。界面不替你选，最后由你决定。
        </p>
        {d.opinions.length === 0 ? (
          <Empty>还没有意见。点“多模型咨询”，或让本地 agent 写入，或在下面写自己的。</Empty>
        ) : (
          <div className="flex flex-col gap-3 md:flex-row md:overflow-x-auto md:pb-2" data-testid="opinions">
            {d.opinions.map((o) => (
              <OpinionColumn key={o.id} opinion={o} />
            ))}
          </div>
        )}
      </Section>

      <Section title="我的意见" id="my-opinion">
        <OwnOpinionForm id={d.id} />
      </Section>

      <Section title={d.status === "open" ? "做决定" : "决定与复盘"} id="resolve">
        <ResolveSection decision={d} />
      </Section>
    </>
  );
}

function ConsultButton({ id }: { id: string }) {
  const qc = useQueryClient();
  const consult = useMutation({
    mutationFn: () => api.consult(id),
    onSuccess: () => invalidateDecision(qc, id),
  });
  const failed = consult.data?.filter((o) => o.content.error) ?? [];
  // 服务器在没配置模型时返回 400 和中文说明，直接展示
  const errorMsg = consult.error ? consult.error.message : null;
  return (
    <div className="flex flex-col items-end">
      <Button variant="primary" size="sm" disabled={consult.isPending} onClick={() => consult.mutate()}>
        {consult.isPending ? "咨询中…（可能要一分钟）" : "多模型咨询"}
      </Button>
      {consult.data && consult.data.length === 0 && (
        <p role="alert" className="mt-1 text-sm text-amber-800 dark:text-amber-300">
          没有配置任何模型提供方，无法咨询。
        </p>
      )}
      {failed.length > 0 && (
        <p role="alert" className="mt-1 text-sm text-amber-800 dark:text-amber-300">
          {failed.length} 家调用失败：{failed.map((o) => o.sourceName).join("、")}
        </p>
      )}
      {errorMsg && <ErrorText error={errorMsg} />}
    </div>
  );
}

const ROWS: { key: "upper" | "middle" | "lower" | "recommendation"; label: string }[] = [
  { key: "upper", label: "上策" },
  { key: "middle", label: "中策" },
  { key: "lower", label: "下策" },
  { key: "recommendation", label: "建议" },
];

function OpinionColumn({ opinion }: { opinion: DecisionOpinion }) {
  const c = opinion.content;
  return (
    <article
      className="rounded-xl border border-slate-200 bg-white p-3 md:w-80 md:shrink-0 dark:border-slate-700 dark:bg-slate-900"
      aria-label={`${OPINION_SOURCE_LABELS[opinion.sourceType]} ${opinion.sourceName} 的意见`}
    >
      <header className="mb-2 flex flex-wrap items-center gap-1.5">
        <Badge tone={opinion.sourceType === "model" ? "sky" : opinion.sourceType === "agent" ? "indigo" : "green"}>
          {OPINION_SOURCE_LABELS[opinion.sourceType]}
        </Badge>
        <span className="font-semibold">{opinion.sourceName}</span>
        <MachineBadge name={opinion.machineName} />
        <span className="w-full text-xs text-slate-600 dark:text-slate-400">{fmtDateTime(opinion.createdAt)}</span>
      </header>
      {c.error ? (
        <p className="text-sm text-rose-700 dark:text-rose-300">调用失败：{c.error}</p>
      ) : (
        <dl className="space-y-2 text-sm">
          {ROWS.map((r) =>
            c[r.key] ? (
              <div key={r.key}>
                <dt className="font-semibold text-slate-800 dark:text-slate-200">{r.label}</dt>
                <dd className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">{c[r.key]}</dd>
              </div>
            ) : null,
          )}
          {c.risks && c.risks.length > 0 && (
            <div>
              <dt className="font-semibold text-slate-800 dark:text-slate-200">风险</dt>
              <dd>
                <ul className="list-disc pl-5 text-slate-700 dark:text-slate-300">
                  {c.risks.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
          {c.text && (
            <div>
              <dt className="font-semibold text-slate-800 dark:text-slate-200">补充</dt>
              <dd>
                <Markdown>{c.text}</Markdown>
              </dd>
            </div>
          )}
        </dl>
      )}
    </article>
  );
}

function OwnOpinionForm({ id }: { id: string }) {
  const qc = useQueryClient();
  const [upper, setUpper] = useState("");
  const [middle, setMiddle] = useState("");
  const [lower, setLower] = useState("");
  const [recommendation, setRecommendation] = useState("");
  const [risks, setRisks] = useState("");
  const [text, setText] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const add = useMutation({
    mutationFn: (input: Parameters<typeof api.addOpinion>[1]) => api.addOpinion(id, input),
    onSuccess: async () => {
      setUpper("");
      setMiddle("");
      setLower("");
      setRecommendation("");
      setRisks("");
      setText("");
      await invalidateDecision(qc, id);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const opt = (s: string) => (s.trim() ? s.trim() : undefined);
    const content = {
      upper: opt(upper),
      middle: opt(middle),
      lower: opt(lower),
      recommendation: opt(recommendation),
      risks: risks
        .split("\n")
        .map((r) => r.trim())
        .filter(Boolean),
      text: opt(text),
    };
    if (!content.upper && !content.middle && !content.lower && !content.recommendation && !content.text && content.risks.length === 0) {
      setFormError("至少写一项");
      return;
    }
    const parsed = opinionInput.safeParse({ sourceType: "user", sourceName: "我", content });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "输入有误");
      return;
    }
    setFormError(null);
    add.mutate(parsed.data);
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-3" aria-label="写我的意见">
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="上策">
            <textarea className={inputCls} rows={2} value={upper} onChange={(e) => setUpper(e.target.value)} />
          </Field>
          <Field label="中策">
            <textarea className={inputCls} rows={2} value={middle} onChange={(e) => setMiddle(e.target.value)} />
          </Field>
          <Field label="下策">
            <textarea className={inputCls} rows={2} value={lower} onChange={(e) => setLower(e.target.value)} />
          </Field>
        </div>
        <Field label="建议">
          <textarea className={inputCls} rows={2} value={recommendation} onChange={(e) => setRecommendation(e.target.value)} />
        </Field>
        <Field label="风险" hint="每行一条">
          <textarea className={inputCls} rows={2} value={risks} onChange={(e) => setRisks(e.target.value)} />
        </Field>
        <Field label="补充（支持 Markdown）">
          <textarea className={inputCls} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <ErrorText error={formError ?? add.error} />
        <Button type="submit" variant="primary" disabled={add.isPending}>
          添加我的意见
        </Button>
      </form>
    </Card>
  );
}

function ResolveSection({ decision }: { decision: DecisionDetail }) {
  const qc = useQueryClient();
  const [chosen, setChosen] = useState(decision.chosen ?? "");
  const [rationale, setRationale] = useState(decision.rationale ?? "");
  const [reviewAt, setReviewAt] = useState(decision.reviewAt ?? "");
  const [outcome, setOutcome] = useState(decision.outcome ?? "");
  const [formError, setFormError] = useState<string | null>(null);

  const update = useMutation({
    mutationFn: (input: Parameters<typeof api.updateDecision>[1]) => api.updateDecision(decision.id, input),
    onSuccess: () => invalidateDecision(qc, decision.id),
  });

  function resolve(e: FormEvent) {
    e.preventDefault();
    if (!chosen.trim()) {
      setFormError("请写下你的选择");
      return;
    }
    const parsed = updateDecisionInput.safeParse({
      status: "decided",
      chosen: chosen.trim(),
      rationale: rationale.trim() || null,
      reviewAt: reviewAt || null,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "输入有误");
      return;
    }
    setFormError(null);
    update.mutate(parsed.data);
  }

  function review(e: FormEvent) {
    e.preventDefault();
    if (!outcome.trim()) {
      setFormError("请写下实际结果");
      return;
    }
    setFormError(null);
    update.mutate({ status: "reviewed", outcome: outcome.trim() });
  }

  if (decision.status === "open") {
    return (
      <Card>
        <form onSubmit={resolve} className="space-y-3" aria-label="做决定">
          <Field label="我的选择">
            {decision.options.length > 0 ? (
              <>
                <input className={inputCls} list="decision-options" value={chosen} onChange={(e) => setChosen(e.target.value)} />
                <datalist id="decision-options">
                  {decision.options.map((o, i) => (
                    <option key={i} value={o.title} />
                  ))}
                </datalist>
              </>
            ) : (
              <input className={inputCls} value={chosen} onChange={(e) => setChosen(e.target.value)} />
            )}
          </Field>
          <Field label="理由">
            <textarea className={inputCls} rows={3} value={rationale} onChange={(e) => setRationale(e.target.value)} />
          </Field>
          <Field label="复盘日期" hint="到时候回来看看结果如何" className="max-w-48">
            <input type="date" className={inputCls} value={reviewAt} onChange={(e) => setReviewAt(e.target.value)} />
          </Field>
          <ErrorText error={formError ?? update.error} />
          <Button type="submit" variant="primary" disabled={update.isPending}>
            确定决定
          </Button>
        </form>
      </Card>
    );
  }

  return (
    <Card>
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="font-semibold">选择</dt>
          <dd>{decision.chosen}</dd>
        </div>
        {decision.rationale && (
          <div>
            <dt className="font-semibold">理由</dt>
            <dd className="whitespace-pre-wrap">{decision.rationale}</dd>
          </div>
        )}
        {decision.decidedAt && (
          <div>
            <dt className="font-semibold">决定于</dt>
            <dd>{fmtDateTime(decision.decidedAt)}</dd>
          </div>
        )}
        {decision.reviewAt && (
          <div>
            <dt className="font-semibold">复盘日期</dt>
            <dd>{decision.reviewAt}</dd>
          </div>
        )}
        {decision.status === "reviewed" && (
          <div>
            <dt className="font-semibold">实际结果</dt>
            <dd className="whitespace-pre-wrap">{decision.outcome}</dd>
          </div>
        )}
      </dl>
      {decision.status === "decided" && (
        <form onSubmit={review} className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="记录复盘">
          <Field label="实际结果如何">
            <textarea className={inputCls} rows={3} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
          </Field>
          <ErrorText error={formError ?? update.error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={update.isPending}>
              记录复盘
            </Button>
            <Button
              disabled={update.isPending}
              onClick={() => {
                if (window.confirm("重新打开这个决策？已写的选择会保留。")) update.mutate({ status: "open" });
              }}
            >
              重新打开
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function EditDecisionForm({ decision, onDone }: { decision: DecisionDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const goals = useAllGoals();
  const [title, setTitle] = useState(decision.title);
  const [context, setContext] = useState(decision.context);
  const [options, setOptions] = useState<OptionDraft[]>(
    decision.options.map((o) => ({ title: o.title, detail: o.detail ?? "" })),
  );
  const [goalIds, setGoalIds] = useState(decision.goalIds);
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (input: Parameters<typeof api.updateDecision>[1]) => api.updateDecision(decision.id, input),
    onSuccess: async () => {
      await invalidateDecision(qc, decision.id);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = updateDecisionInput.safeParse({
      title: title.trim(),
      context,
      options: options
        .filter((o) => o.title.trim())
        .map((o) => ({ title: o.title.trim(), ...(o.detail.trim() ? { detail: o.detail.trim() } : {}) })),
      goalIds,
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "输入有误");
      return;
    }
    setFormError(null);
    save.mutate(parsed.data);
  }

  return (
    <form onSubmit={submit} className="mt-4 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="编辑决策">
      <Field label="标题">
        <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="背景（支持 Markdown）">
        <textarea className={inputCls} rows={6} value={context} onChange={(e) => setContext(e.target.value)} />
      </Field>
      <OptionsEditor options={options} onChange={setOptions} />
      <GoalMultiSelect goals={goals.data ?? []} value={goalIds} onChange={setGoalIds} />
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
