// 设置：机器和 token、自述/原则、模型提供方、隐私开关、导出、退出
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { createMachineInput, type CreateMachineResult, type DocKey } from "@life/shared";
import { api } from "../api.ts";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorText,
  Field,
  LiveMessage,
  Loading,
  MachineBadge,
  Markdown,
  PageTitle,
  Section,
  inputCls,
} from "../components/ui.tsx";
import { downloadBlob, fmtDateTime } from "../lib/format.ts";
import { keys, useMe } from "../lib/queries.ts";

export function SettingsPage() {
  return (
    <>
      <PageTitle>设置</PageTitle>
      <MachinesSection />
      <DocSection docKey="profile" title="个人自述" hint="职业、阶段、约束。agent 每次会话开始都会读" />
      <DocSection docKey="principles" title="个人原则" hint="你的价值观和做事原则。agent 给建议时以此为准" />
      <ProvidersSection />
      <PrivacySection />
      <DataSection />
    </>
  );
}

// ---------- 机器 ----------

function MachinesSection() {
  const qc = useQueryClient();
  const me = useMe();
  const machines = useQuery({ queryKey: keys.machines, queryFn: api.machines });
  const [name, setName] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateMachineResult | null>(null);

  const create = useMutation({
    mutationFn: api.createMachine,
    onSuccess: async (res) => {
      setCreated(res);
      setName("");
      await qc.invalidateQueries({ queryKey: keys.machines });
    },
  });
  const revoke = useMutation({
    mutationFn: api.revokeMachine,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.machines }),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = createMachineInput.safeParse({ name: name.trim() });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "名称不合法");
      return;
    }
    setFormError(null);
    setCreated(null);
    create.mutate(parsed.data.name);
  }

  return (
    <Section title="机器与 token" id="machines">
      <p className="mb-1 text-sm text-slate-600 dark:text-slate-400">
        每台电脑一个 token，MCP 用它连接服务器。服务器按 token 记录每条信息来自哪台电脑。
      </p>
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-400">
        手机 app 也用 token：新建一台叫 <code className="font-mono">android</code> 的机器，把生成的 token
        粘贴到手机 app 首次启动的设置页（服务器地址填 <code className="font-mono break-all">{window.location.origin}</code>）。
      </p>
      {created && <TokenOnce result={created} onClose={() => setCreated(null)} />}
      <Card className="mb-3">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2" aria-label="添加机器">
          <Field label="机器名" hint="字母、数字、点、下划线、横线，例如 macbook-home、android" className="min-w-48 flex-1">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Button type="submit" variant="primary" disabled={create.isPending} className="mb-5">
            生成 token
          </Button>
        </form>
        <ErrorText error={formError ?? create.error} />
      </Card>

      {machines.isPending ? (
        <Loading />
      ) : machines.isError ? (
        <ErrorText error={machines.error} />
      ) : machines.data.length === 0 ? (
        <Empty>还没有机器</Empty>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
          {machines.data.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 p-3">
              <MachineBadge name={m.name} />
              {m.kind === "web" && <Badge>网页</Badge>}
              {me.data?.machine.id === m.id && <Badge tone="indigo">当前</Badge>}
              <span className="text-xs text-slate-600 dark:text-slate-400">
                {m.lastSeenAt ? `最近活动 ${fmtDateTime(m.lastSeenAt)}` : "从未使用"}
              </span>
              {m.kind !== "web" && (
                <Button
                  size="sm"
                  variant="danger"
                  className="ml-auto"
                  disabled={revoke.isPending}
                  aria-label={`吊销 ${m.name} 的 token`}
                  onClick={() => {
                    if (window.confirm(`吊销「${m.name}」？这台电脑上的 MCP 会立刻无法访问服务器，已有记录保留。`)) {
                      revoke.mutate(m.id);
                    }
                  }}
                >
                  吊销
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorText error={revoke.error} />
    </Section>
  );
}

/** 按名字猜是不是手机，只影响提示文案 */
const isPhone = (name: string) => /android|phone|mobile|手机|ios|iphone|pixel/i.test(name);

function TokenOnce({ result, onClose }: { result: CreateMachineResult; onClose: () => void }) {
  const [copied, setCopied] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(result.token);
      setCopied("已复制到剪贴板");
    } catch {
      setCopied("复制失败，请手动选中复制");
    }
  }
  return (
    <div
      role="alert"
      className="mb-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4 dark:border-amber-600 dark:bg-amber-950/50"
    >
      <p className="font-semibold text-amber-900 dark:text-amber-100">
        「{result.machine.name}」的 token 只显示这一次
      </p>
      <p className="mt-1 text-sm text-amber-900 dark:text-amber-200">
        {isPhone(result.machine.name)
          ? `关掉后无法再查看。请粘贴到手机 app 的设置页，服务器地址填 ${window.location.origin}。`
          : "关掉后无法再查看。请放进那台电脑的环境变量 LIFE_TOKEN 或 ~/.config/life_sys/config.json，不要提交到仓库。"}
      </p>
      <label className="mt-2 block">
        <span className="sr-only">token</span>
        <input
          readOnly
          className={`${inputCls} font-mono text-sm`}
          value={result.token}
          onFocus={(e) => e.target.select()}
          data-testid="machine-token"
        />
      </label>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" variant="primary" onClick={copy}>
          复制
        </Button>
        <Button size="sm" onClick={onClose}>
          我已保存，关闭
        </Button>
        <LiveMessage>{copied}</LiveMessage>
      </div>
    </div>
  );
}

// ---------- 文档 ----------

function DocSection({ docKey, title, hint }: { docKey: DocKey; title: string; hint: string }) {
  const qc = useQueryClient();
  const doc = useQuery({ queryKey: keys.doc(docKey), queryFn: () => api.doc(docKey) });
  const [content, setContent] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    if (doc.data && content === null) setContent(doc.data.content);
  }, [doc.data, content]);

  const save = useMutation({
    mutationFn: (c: string) => api.saveDoc(docKey, c),
    onSuccess: async (d) => {
      setSaved(`已保存 ${fmtDateTime(d.updatedAt)}`);
      qc.setQueryData(keys.doc(docKey), d);
      await qc.invalidateQueries({ queryKey: keys.overview });
    },
  });

  const value = content ?? "";
  const dirty = doc.data ? value !== doc.data.content : false;

  return (
    <Section title={title} id={`doc-${docKey}`}>
      <p className="mb-2 text-sm text-slate-600 dark:text-slate-400">{hint}</p>
      {doc.isPending ? (
        <Loading />
      ) : doc.isError ? (
        <ErrorText error={doc.error} />
      ) : (
        <Card>
          <div role="group" aria-label={`${title}编辑方式`} className="mb-2 flex gap-1">
            {(
              [
                [false, "编辑"],
                [true, "预览"],
              ] as const
            ).map(([p, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={preview === p}
                onClick={() => setPreview(p)}
                className={`min-h-8 rounded-md px-3 text-sm font-medium ${
                  preview === p
                    ? "bg-indigo-600 text-white dark:bg-indigo-400 dark:text-slate-950"
                    : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {preview ? (
            <div className="min-h-40 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              {value.trim() ? <Markdown>{value}</Markdown> : <p className="text-sm text-slate-500">（空）</p>}
            </div>
          ) : (
            <Field label={`${title}（Markdown）`}>
              <textarea
                className={`${inputCls} font-mono text-sm`}
                rows={10}
                value={value}
                onChange={(e) => {
                  setContent(e.target.value);
                  setSaved("");
                }}
              />
            </Field>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button variant="primary" size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate(value)}>
              保存
            </Button>
            {doc.data.updatedAt && !saved && (
              <span className="text-xs text-slate-600 dark:text-slate-400">
                上次更新 {fmtDateTime(doc.data.updatedAt)}
                {doc.data.machineName && `（${doc.data.machineName}）`}
              </span>
            )}
            <LiveMessage>{saved}</LiveMessage>
          </div>
          <ErrorText error={save.error} />
        </Card>
      )}
    </Section>
  );
}

// ---------- 模型提供方 ----------

function ProvidersSection() {
  const providers = useQuery({ queryKey: keys.providers, queryFn: api.providers });
  return (
    <Section title="模型提供方" id="providers">
      <p className="mb-2 text-sm text-slate-600 dark:text-slate-400">
        在服务器的 config/llm.json 或环境变量里配置。没有配置时，服务器端粗分析和多模型咨询都会跳过。
      </p>
      {providers.isPending ? (
        <Loading />
      ) : providers.isError ? (
        <ErrorText error={providers.error} />
      ) : providers.data.length === 0 ? (
        <Empty>还没有配置模型提供方</Empty>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-900">
          {providers.data.map((p) => (
            <li key={p.name} className="flex flex-wrap items-center gap-2 p-3 text-sm">
              <span className="font-semibold">{p.name}</span>
              <Badge tone="sky">{p.type}</Badge>
              <span className="font-mono text-xs">{p.model}</span>
              {p.isAnalyzer && <Badge tone="green">用于粗分析</Badge>}
              <span className="w-full truncate text-xs text-slate-600 dark:text-slate-400">{p.baseUrl}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------- 隐私 ----------

function PrivacySection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: keys.settings, queryFn: api.settings });
  const update = useMutation({
    mutationFn: api.updateSettings,
    onSuccess: (s) => qc.setQueryData(keys.settings, s),
  });
  const on = update.isPending ? !!update.variables?.journalToLlm : !!settings.data?.journalToLlm;

  return (
    <Section title="隐私" id="privacy">
      <Card>
        {settings.isPending ? (
          <Loading />
        ) : settings.isError ? (
          <ErrorText error={settings.error} />
        ) : (
          <div className="flex items-start gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-labelledby="privacy-journal-label"
              aria-describedby="privacy-journal-desc"
              disabled={update.isPending}
              onClick={() => update.mutate({ journalToLlm: !on })}
              className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                on ? "bg-indigo-600 dark:bg-indigo-400" : "bg-slate-400 dark:bg-slate-600"
              }`}
            >
              <span
                aria-hidden="true"
                className={`inline-block size-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`}
              />
            </button>
            <div>
              <p id="privacy-journal-label" className="font-medium">
                日记允许发送给服务器端模型{" "}
                <span className="text-sm font-normal text-slate-600 dark:text-slate-400">（{on ? "已开启" : "已关闭"}）</span>
              </p>
              <p id="privacy-journal-desc" className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                默认关闭。关闭时，服务器端的记录粗分析和多模型咨询都不会读取日记内容。开启后，日记可能作为上下文发给你配置的第三方模型
                API。本地 agent 在你自己的对话里读日记不受这个开关影响。
              </p>
            </div>
          </div>
        )}
        <ErrorText error={update.error} />
      </Card>
    </Section>
  );
}

// ---------- 导出与退出 ----------

function DataSection() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const exportData = useMutation({
    mutationFn: api.exportData,
    onSuccess: (blob) => downloadBlob(blob, `life_sys-export-${new Date().toISOString().slice(0, 10)}.json`),
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      qc.clear();
      navigate("/login", { replace: true });
    },
  });
  return (
    <Section title="数据与账号" id="data">
      <Card>
        <div className="flex flex-wrap gap-2">
          <Button disabled={exportData.isPending} onClick={() => exportData.mutate()}>
            {exportData.isPending ? "导出中…" : "导出全部数据（JSON）"}
          </Button>
          <Button variant="danger" disabled={logout.isPending} onClick={() => logout.mutate()}>
            退出登录
          </Button>
        </div>
        <ErrorText error={exportData.error} />
      </Card>
    </Section>
  );
}
