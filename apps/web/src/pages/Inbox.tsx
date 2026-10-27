// 投喂：把文字、链接、图片或 markdown 丢进知识库的 raw/inbox，勾选「立即消化」时服务器 agent 整理成 wiki 页。
// 下面列出最近的消化任务；有排队或进行中的任务时每 3 秒刷新。
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { z } from "zod";
import type { KbInboxInput, KbJob, KbJobStatus } from "@life/shared";
import { api } from "../api.ts";
import { Badge, Button, Card, Checkbox, Empty, ErrorText, Field, LiveMessage, Loading, MachineBadge, PageTitle, Section, inputCls, type Tone } from "../components/ui.tsx";
import { fmtDateTime } from "../lib/format.ts";
import { newClientId } from "../lib/id.ts";
import { kbHref } from "../lib/kb.ts";
import { invalidateKb, isUnavailable, keys, useKbJobs } from "../lib/queries.ts";
import { KbUnavailable } from "./Kb.tsx";

const MAX_FILE = 10 * 1024 * 1024;
const ACCEPT = ".md,.markdown,.txt,text/markdown,text/plain,image/png,image/jpeg,image/webp";
const ALLOWED = /^(text\/(markdown|plain|x-markdown)|image\/(png|jpeg|webp))$/;
const urlSchema = z.string().url();

export function InboxPage() {
  const jobs = useKbJobs();
  return (
    <>
      <PageTitle sub="原稿先存进 raw/inbox 并提交，消化失败也不会丢">投喂</PageTitle>
      {jobs.isError && isUnavailable(jobs.error) ? (
        <KbUnavailable error={jobs.error} />
      ) : (
        <>
          <InboxForm />
          <JobsSection />
        </>
      )}
    </>
  );
}

// ---------- 表单 ----------

function InboxForm() {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [digest, setDigest] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState("");
  // 同一次提交重试时沿用 clientId，服务器会返回已有任务而不是再建一个；内容改了就换新的
  const clientIdRef = useRef<string | null>(null);
  const edited = () => {
    clientIdRef.current = null;
    setDone("");
  };

  const submit = useMutation({
    mutationFn: ({ input, file }: { input: KbInboxInput; file: File | null }) => api.kbInbox(input, file),
    onSuccess: async (job) => {
      clientIdRef.current = null;
      setText("");
      setUrl("");
      setTitle("");
      setFile(null);
      setFileKey((k) => k + 1);
      setDone(job.status === "done" ? `已保存原稿：${job.rawPath}` : `已投喂「${job.title}」，正在排队消化`);
      qc.setQueryData<KbJob[]>(keys.kbJobs, (old) => [job, ...(old ?? []).filter((j) => j.id !== job.id)]);
      await Promise.all([qc.invalidateQueries({ queryKey: keys.kbJobs }), invalidateKb(qc)]);
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    const u = url.trim();
    if (!t && !u && !file) {
      setFormError("文字、链接、文件至少给一个");
      return;
    }
    if (u && !urlSchema.safeParse(u).success) {
      setFormError("链接格式不对，需要以 http:// 或 https:// 开头");
      return;
    }
    if (file && file.size > MAX_FILE) {
      setFormError("文件不能超过 10MB");
      return;
    }
    // 有的系统给 .md 文件的 type 是空串，按扩展名放行，服务器会再校验
    if (file && file.type && !ALLOWED.test(file.type)) {
      setFormError("只支持 markdown、纯文本和 PNG / JPEG / WebP 图片");
      return;
    }
    setFormError(null);
    clientIdRef.current ??= newClientId();
    const input: KbInboxInput = {
      text: t || undefined,
      url: u || undefined,
      title: title.trim() || undefined,
      digest,
      clientId: clientIdRef.current,
    };
    submit.mutate({ input, file });
  }

  return (
    <Section title="新投喂" id="inbox-new">
      <Card>
        <form onSubmit={onSubmit} aria-label="投喂" className="space-y-3">
          <Field label="文字" hint="粘贴文章、聊天记录、想法都行">
            <textarea
              className={inputCls}
              rows={6}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                edited();
              }}
            />
          </Field>
          <Field label="链接" hint="服务器会去抓取网页正文">
            <input
              type="url"
              inputMode="url"
              className={inputCls}
              value={url}
              placeholder="https://"
              onChange={(e) => {
                setUrl(e.target.value);
                edited();
              }}
            />
          </Field>
          <Field label="标题（可选）" hint="不填时服务器从内容里取">
            <input
              className={inputCls}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                edited();
              }}
            />
          </Field>
          <Field label="文件（可选）" hint="图片（PNG、JPEG、WebP）或 markdown，10MB 以内">
            <input
              key={fileKey}
              type="file"
              accept={ACCEPT}
              className="block w-full text-sm text-slate-700 file:mr-3 file:min-h-10 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium dark:text-slate-300 dark:file:border-slate-600 dark:file:bg-slate-800 dark:file:text-slate-100"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                edited();
              }}
            />
          </Field>
          <Checkbox
            label="立即消化"
            hint="让服务器 agent 把它整理成 wiki 页面（写入的页面标记 reviewed: false）。不勾只保存原稿"
            checked={digest}
            onChange={(v) => {
              setDigest(v);
              edited();
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" disabled={submit.isPending}>
              {submit.isPending ? "提交中…" : submit.isError && clientIdRef.current ? "重试" : "投喂"}
            </Button>
            <LiveMessage>{done}</LiveMessage>
          </div>
          <ErrorText error={formError ?? submit.error} />
        </form>
      </Card>
    </Section>
  );
}

// ---------- 任务 ----------

const JOB_STATUS: Record<KbJobStatus, { label: string; tone: Tone }> = {
  queued: { label: "排队中", tone: "slate" },
  running: { label: "消化中", tone: "sky" },
  done: { label: "已完成", tone: "green" },
  failed: { label: "失败", tone: "red" },
};

function JobsSection() {
  const qc = useQueryClient();
  const jobs = useKbJobs();
  const [msg, setMsg] = useState("");
  const prev = useRef<Map<string, KbJobStatus> | null>(null);

  // 轮询时发现任务结束：读屏提示一次，并刷新知识库（新页面出现在目录里）
  useEffect(() => {
    if (!jobs.data) return;
    const now = new Map(jobs.data.map((j) => [j.id, j.status]));
    const before = prev.current;
    prev.current = now;
    if (!before) return;
    const finished = jobs.data.filter((j) => {
      const was = before.get(j.id);
      return (was === "queued" || was === "running") && (j.status === "done" || j.status === "failed");
    });
    if (!finished.length) return;
    setMsg(finished.map((j) => `「${j.title}」${JOB_STATUS[j.status].label}`).join("；"));
    if (finished.some((j) => j.status === "done")) void invalidateKb(qc);
  }, [jobs.data, qc]);

  const retry = useMutation({
    mutationFn: api.retryKbJob,
    onSuccess: async (job) => {
      qc.setQueryData<KbJob[]>(keys.kbJobs, (old) => old?.map((j) => (j.id === job.id ? job : j)));
      await qc.invalidateQueries({ queryKey: keys.kbJobs });
    },
  });

  return (
    <Section title="消化任务" id="inbox-jobs">
      <LiveMessage>{msg}</LiveMessage>
      {jobs.isPending ? (
        <Loading />
      ) : jobs.isError ? (
        <ErrorText error={jobs.error} />
      ) : jobs.data.length === 0 ? (
        <Empty>还没有投喂过</Empty>
      ) : (
        <ul className="space-y-3" data-testid="kb-jobs">
          {jobs.data.map((j) => (
            <JobItem
              key={j.id}
              job={j}
              retrying={retry.isPending && retry.variables === j.id}
              onRetry={() => retry.mutate(j.id)}
            />
          ))}
        </ul>
      )}
      <ErrorText error={retry.error} />
    </Section>
  );
}

function JobItem({ job, retrying, onRetry }: { job: KbJob; retrying: boolean; onRetry: () => void }) {
  const s = JOB_STATUS[job.status];
  return (
    <li
      className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900"
      data-testid="kb-job"
      aria-labelledby={`job-${job.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`job-${job.id}`} className="min-w-0 font-semibold break-words">
          {job.title}
        </h3>
        <Badge tone={s.tone}>{s.label}</Badge>
        <MachineBadge name={job.machineName} />
        <span className="text-xs text-slate-600 dark:text-slate-400">{fmtDateTime(job.createdAt)}</span>
      </div>
      <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
        原稿{" "}
        <Link to={kbHref(job.rawPath)} className="font-mono break-all text-indigo-700 underline dark:text-indigo-300">
          {job.rawPath}
        </Link>
      </p>

      {job.status === "done" &&
        (job.changedPaths.length ? (
          <div className="mt-2">
            <p className="text-sm text-slate-700 dark:text-slate-300">改动了 {job.changedPaths.length} 个文件：</p>
            <ul className="mt-1 space-y-1">
              {job.changedPaths.map((p) => (
                <li key={p}>
                  <Link to={kbHref(p)} className="font-mono text-sm break-all text-indigo-700 underline dark:text-indigo-300">
                    {p}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">只保存了原稿，没有改动 wiki</p>
        ))}

      {job.status === "failed" && (
        <div className="mt-2">
          <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">
            {job.error ?? "消化失败（没有错误信息）"}
          </p>
          <Button
            size="sm"
            className="mt-2"
            disabled={retrying}
            aria-label={`重试「${job.title}」`}
            onClick={onRetry}
          >
            {retrying ? "重试中…" : "重试"}
          </Button>
        </div>
      )}
    </li>
  );
}
