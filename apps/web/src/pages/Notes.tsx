// Agent 动态：各台电脑上的 agent 同步上来的对话要点
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../api.ts";
import { Empty, ErrorText, Field, Loading, MachineBadge, Markdown, PageTitle, inputCls } from "../components/ui.tsx";
import { fmtDateTime, indexGoals, machineColor } from "../lib/format.ts";
import { keys, useAllGoals, useMe } from "../lib/queries.ts";

export function NotesPage() {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const me = useMe();
  const goals = useAllGoals();
  const goalIndex = indexGoals(goals.data);

  // 输入停顿 300ms 再搜
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(t);
  }, [input]);

  const notes = useQuery({
    queryKey: [...keys.notes, q],
    queryFn: () => api.notes({ q: q || undefined, limit: 200 }),
    placeholderData: (prev) => prev,
  });
  const here = me.data?.machine.name;

  return (
    <>
      <PageTitle sub="各台电脑上的 agent 同步上来的对话要点。文件引用只是路径，原文留在那台电脑上">Agent 动态</PageTitle>
      <form role="search" className="mb-4" onSubmit={(e) => e.preventDefault()}>
        <Field label="搜索笔记">
          <input
            type="search"
            className={inputCls}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="标题或摘要里的关键词"
          />
        </Field>
      </form>

      {notes.isPending ? (
        <Loading />
      ) : notes.isError ? (
        <ErrorText error={notes.error} />
      ) : notes.data.length === 0 ? (
        <Empty>{q ? `没有包含“${q}”的笔记` : "还没有 agent 笔记"}</Empty>
      ) : (
        <ul className={`space-y-3 ${notes.isPlaceholderData ? "opacity-60" : ""}`} aria-busy={notes.isFetching}>
          {notes.data.map((n) => (
            <li key={n.id} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold">{n.title}</h2>
                <MachineBadge name={n.machineName} />
                <span className="text-xs text-slate-600 dark:text-slate-400">{fmtDateTime(n.createdAt)}</span>
              </div>
              <div className="mt-2">
                <Markdown>{n.summary}</Markdown>
              </div>
              {n.goalIds.length > 0 && (
                <p className="mt-2 flex flex-wrap gap-2 text-sm">
                  <span className="text-slate-600 dark:text-slate-400">关联目标：</span>
                  {n.goalIds.map((gid) => (
                    <Link key={gid} to={`/goals/${gid}`} className="text-indigo-700 underline dark:text-indigo-300">
                      {goalIndex.get(gid)?.goal.title ?? "已删除的目标"}
                    </Link>
                  ))}
                </p>
              )}
              {n.refs.length > 0 && (
                <div className="mt-2">
                  <p className="text-sm text-slate-600 dark:text-slate-400">引用的文件：</p>
                  <ul className="mt-1 space-y-1">
                    {n.refs.map((r, i) => (
                      <li key={i} className="text-sm">
                        <code
                          className={`rounded px-1.5 py-0.5 font-mono text-xs break-all ${machineColor(r.machine)}`}
                        >
                          {r.machine}:{r.workspace ? `${r.workspace}/` : ""}
                          {r.path}
                        </code>
                        {r.note && <span className="ml-2 text-slate-700 dark:text-slate-300">{r.note}</span>}
                        <span className="block text-xs text-slate-600 dark:text-slate-400">
                          {r.machine === here
                            ? "该文件在当前机器上"
                            : `该文件只在 ${r.machine} 上，这里读不到原文，只能看摘要`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
