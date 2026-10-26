// 日记：情绪曲线、日记列表、新建/编辑
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, journalInput, updateJournalInput, type JournalEntry } from "@life/shared";
import { api } from "../api.ts";
import { MoodChart } from "../components/MoodChart.tsx";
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
import { fmtTime } from "../lib/format.ts";
import { invalidateJournal, keys, useToday } from "../lib/queries.ts";

const RANGES = [30, 60, 90] as const;
type Range = (typeof RANGES)[number];

export function JournalPage() {
  const today = useToday();
  const [range, setRange] = useState<Range>(30);
  const [creating, setCreating] = useState(false);
  const from = addDays(today, -(range - 1));

  const entries = useQuery({
    queryKey: [...keys.journal, { from, to: today }],
    queryFn: () => api.journal({ from, to: today, limit: 500 }),
    placeholderData: (prev) => prev,
  });

  return (
    <>
      <PageTitle sub="日记默认不发给服务器端模型，可在设置里修改">日记</PageTitle>

      <div role="group" aria-label="时间范围" className="mb-3 flex gap-1">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={range === r}
            onClick={() => setRange(r)}
            className={`min-h-9 rounded-lg border px-3 text-sm font-medium ${
              range === r
                ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-400 dark:text-slate-950"
                : "border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            }`}
          >
            近 {r} 天
          </button>
        ))}
      </div>

      <Section title="心情与精力" id="chart">
        <Card className={entries.isPlaceholderData ? "opacity-60 transition-opacity" : ""}>
          {entries.isPending ? (
            <Loading />
          ) : entries.isError ? (
            <ErrorText error={entries.error} />
          ) : (
            <MoodChart entries={entries.data} from={from} to={today} />
          )}
        </Card>
      </Section>

      <Section
        title="日记"
        id="entries"
        actions={
          <Button variant="primary" size="sm" aria-expanded={creating} onClick={() => setCreating((v) => !v)}>
            {creating ? "收起" : "写日记"}
          </Button>
        }
      >
        {creating && <JournalForm today={today} onDone={() => setCreating(false)} />}
        {entries.data && entries.data.length === 0 && !creating && <Empty>这段时间还没有日记</Empty>}
        {entries.data && entries.data.length > 0 && (
          <ul className="space-y-2" data-testid="journal-list">
            {[...entries.data]
              .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
              .map((e) => (
                <JournalItem key={e.id} entry={e} today={today} />
              ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function JournalItem({ entry, today }: { entry: JournalEntry; today: string }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteJournal(entry.id),
    onSuccess: () => invalidateJournal(qc),
  });

  if (editing) return <JournalForm today={today} entry={entry} onDone={() => setEditing(false)} />;

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{entry.date}</span>
        <span className="text-xs text-slate-600 dark:text-slate-400">{fmtTime(entry.createdAt)}</span>
        <span>心情 {entry.mood}</span>
        {entry.energy !== null && <span>精力 {entry.energy}</span>}
        <MachineBadge name={entry.machineName} />
        {entry.tags.map((t) => (
          <Badge key={t} tone="indigo">
            #{t}
          </Badge>
        ))}
      </div>
      {entry.content && (
        <div className="mt-2">
          <Markdown>{entry.content}</Markdown>
        </div>
      )}
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`编辑 ${entry.date} 的日记`}>
          编辑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-rose-700 dark:text-rose-300"
          disabled={remove.isPending}
          aria-label={`删除 ${entry.date} 的日记`}
          onClick={() => {
            if (window.confirm(`删除 ${entry.date} 的这条日记？不能恢复。`)) remove.mutate();
          }}
        >
          删除
        </Button>
      </div>
      <ErrorText error={remove.error} />
    </li>
  );
}

function ScorePicker({
  label,
  value,
  onChange,
  optional,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  optional?: boolean;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">
        {label}
        {optional && "（可选）"}
      </legend>
      <div className="flex flex-wrap gap-1">
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={value === n}
            aria-label={`${label} ${n} 分`}
            onClick={() => onChange(optional && value === n ? null : n)}
            className={`size-10 rounded-lg border text-sm font-semibold tabular-nums ${
              value === n
                ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-400 dark:bg-indigo-400 dark:text-slate-950"
                : "border-slate-300 bg-white text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            }`}
          >
            {n}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function JournalForm({ today, entry, onDone }: { today: string; entry?: JournalEntry; onDone: () => void }) {
  const qc = useQueryClient();
  const [date, setDate] = useState(entry?.date ?? today);
  const [mood, setMood] = useState<number | null>(entry?.mood ?? null);
  const [energy, setEnergy] = useState<number | null>(entry?.energy ?? null);
  const [content, setContent] = useState(entry?.content ?? "");
  const [tags, setTags] = useState(entry?.tags.join(" ") ?? "");
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async (input: Record<string, unknown>) =>
      entry
        ? api.updateJournal(entry.id, input)
        : api.createJournal(input as Parameters<typeof api.createJournal>[0]),
    onSuccess: async () => {
      await invalidateJournal(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (mood === null) {
      setFormError("请给心情打分");
      return;
    }
    const input = {
      date,
      mood,
      energy,
      content,
      tags: tags
        .split(/[\s,，、#]+/)
        .map((t) => t.trim())
        .filter(Boolean),
    };
    const parsed = (entry ? updateJournalInput : journalInput).safeParse(input);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "输入有误");
      return;
    }
    setFormError(null);
    save.mutate(parsed.data);
  }

  return (
    <Card className="mb-3">
      <form onSubmit={submit} className="space-y-3" aria-label={entry ? "编辑日记" : "写日记"}>
        <Field label="日期" className="max-w-48">
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <ScorePicker label="心情" value={mood} onChange={setMood} />
        <ScorePicker label="精力" value={energy} onChange={setEnergy} optional />
        <Field label="内容（支持 Markdown）">
          <textarea className={inputCls} rows={5} value={content} onChange={(e) => setContent(e.target.value)} />
        </Field>
        <Field label="标签" hint="用空格或逗号分隔">
          <input className={inputCls} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="工作 睡眠" />
        </Field>
        <ErrorText error={formError ?? save.error} />
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={save.isPending}>
            保存
          </Button>
          <Button onClick={onDone}>取消</Button>
        </div>
      </form>
    </Card>
  );
}
