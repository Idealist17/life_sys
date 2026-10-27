// 对话：和服务器端 agent 聊天。回复按 SSE 流式显示；工具调用显示成卡片，结构性改动要点「同意」才执行。
// /chat 是新对话，收到 conversation 事件后跳到 /chat/:id（同一个组件，流不中断）。
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import type { ChatConversation, ChatMessage, ChatStreamEvent, ToolCallStatus } from "@life/shared";
import { ApiError, api, errorText } from "../api.ts";
import { Badge, Button, Card, Empty, ErrorText, Loading, MachineBadge, Markdown, inputCls, type Tone } from "../components/ui.tsx";
import { applyChatEvent, pendingConfirm, type ToolCallBlock } from "../lib/chat.ts";
import { fmtDateTime } from "../lib/format.ts";
import { newClientId } from "../lib/id.ts";
import { isUnavailable, keys, useConversation, useConversations } from "../lib/queries.ts";

export function ChatPage() {
  const { id } = useParams();
  const list = useConversations();

  if (list.isError && isUnavailable(list.error)) return <ChatUnavailable error={list.error} />;

  return (
    <div className="flex flex-col gap-6 md:grid md:grid-cols-[16rem_minmax(0,1fr)]">
      {/* 手机：/chat 先显示新对话输入框，下面是列表；/chat/:id 只显示对话本身 */}
      <div className="min-w-0 md:col-start-2 md:row-start-1">
        <Thread id={id} />
      </div>
      <aside className={`md:col-start-1 md:row-start-1 ${id ? "hidden md:block" : ""}`}>
        <ConversationList activeId={id} />
      </aside>
    </div>
  );
}

function chatErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return `这段对话还在处理上一条消息，等它结束再发。（${err.message}）`;
    if (err.status === 503) return `服务器还没有配置对话模型，暂时不能对话。（${err.message}）`;
    if (err.status === 501) return "服务器这个版本还没有对话功能。";
  }
  return errorText(err);
}

function ChatUnavailable({ error }: { error: unknown }) {
  return (
    <Card testId="chat-unavailable">
      <h1 className="text-lg font-semibold">对话暂不可用</h1>
      <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">{chatErrorText(error)}</p>
    </Card>
  );
}

// ---------- 对话列表 ----------

function ConversationList({ activeId }: { activeId: string | undefined }) {
  const list = useConversations();
  return (
    <section aria-labelledby="chat-list-title">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="chat-list-title" className="text-lg font-semibold">
          最近的对话
        </h2>
        {activeId && (
          <Link
            to="/chat"
            className="inline-flex min-h-8 items-center rounded-lg border border-slate-300 px-2.5 text-sm font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
          >
            新对话
          </Link>
        )}
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText error={chatErrorText(list.error)} />
      ) : list.data.length === 0 ? (
        <Empty>还没有对话</Empty>
      ) : (
        <ul className="space-y-1" data-testid="chat-list">
          {list.data.map((c) => (
            <li key={c.id}>
              <Link
                to={`/chat/${encodeURIComponent(c.id)}`}
                aria-current={c.id === activeId ? "page" : undefined}
                className={`block rounded-lg px-3 py-2 ${
                  c.id === activeId
                    ? "bg-indigo-50 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-100"
                    : "hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                <span className="block truncate font-medium">{c.title || "（无标题）"}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                  {fmtDateTime(c.updatedAt)}
                  {c.status === "ended" && <Badge>已结束</Badge>}
                  <MachineBadge name={c.machineName} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- 对话内容 ----------

type Emit = (e: ChatStreamEvent) => void;

function Thread({ id }: { id: string | undefined }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const detail = useConversation(id);

  // 流式期间的本地消息（null 时直接用服务器数据）
  const [live, setLive] = useState<ChatMessage[] | null>(null);
  const [newConv, setNewConv] = useState<ChatConversation | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [status, setStatus] = useState("");
  const [draft, setDraft] = useState("");
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const [endedMsg, setEndedMsg] = useState(false);

  /** 当前流属于哪个对话；收到 conversation 事件时先改它再跳转，跳转就不会被当成"换对话" */
  const ownIdRef = useRef(id);
  const abortRef = useRef<AbortController | null>(null);
  const runRef = useRef(0);
  /** 发送失败时保留文本和 clientId，原样重试时沿用同一个 clientId */
  const retryRef = useRef<{ text: string; clientId: string } | null>(null);
  const stickRef = useRef(true);
  const endRef = useRef<HTMLDivElement>(null);

  // 换到别的对话：丢掉本地状态，停止读旧的流
  useEffect(() => {
    if (id === ownIdRef.current) return;
    ownIdRef.current = id;
    abortRef.current?.abort();
    abortRef.current = null;
    runRef.current++;
    setLive(null);
    setNewConv(null);
    setStreaming(false);
    setError(null);
    setStatus("");
    setDraft("");
    setDecisions({});
    setEndedMsg(false);
    retryRef.current = null;
  }, [id]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const onScroll = () => {
      stickRef.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const messages = live ?? (id ? detail.data?.messages : undefined) ?? [];
  const conv: ChatConversation | null = (id ? detail.data : null) ?? (newConv && newConv.id === id ? newConv : null);
  const pending = streaming ? null : pendingConfirm(messages);

  // 跟随新内容滚到底（用户自己往上翻时不打扰）
  useEffect(() => {
    if (!stickRef.current) return;
    const raf = requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    return () => cancelAnimationFrame(raf);
  }, [messages, streaming]);

  async function run(base: ChatMessage[], call: (emit: Emit, signal: AbortSignal) => Promise<void>, onFailEarly?: () => void) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const myRun = ++runRef.current;
    let convId = ownIdRef.current ?? "";
    let finished = false;
    let started = false;
    let awaiting = false;
    let streamErr: string | null = null;

    setLive(base);
    setStreaming(true);
    setError(null);
    setEndedMsg(false);
    setStatus("正在回复…");
    stickRef.current = true;

    const emit: Emit = (e) => {
      if (ctrl.signal.aborted) return;
      if (e.type === "conversation") {
        convId = e.conversation.id;
        setNewConv(e.conversation);
        qc.setQueryData<ChatConversation[]>(keys.conversations, (old) => [
          e.conversation,
          ...(old ?? []).filter((c) => c.id !== e.conversation.id),
        ]);
        if (ownIdRef.current !== convId) {
          ownIdRef.current = convId;
          navigate(`/chat/${encodeURIComponent(convId)}`, { replace: true, state: { keepFocus: true } });
        }
      }
      if (e.type === "user_message") {
        started = true;
        retryRef.current = null;
      }
      if (e.type === "done") finished = true;
      if (e.type === "awaiting_confirm") finished = awaiting = true;
      if (e.type === "error") {
        finished = true;
        streamErr = e.error;
      }
      setLive((prev) => applyChatEvent(prev ?? [], e, convId));
    };

    try {
      await call(emit, ctrl.signal);
      if (streamErr) throw new Error(streamErr);
      if (!finished) throw new ApiError(0, "连接中断，回复可能不完整");
      setStatus(awaiting ? "有操作等你确认" : "回复完成");
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err);
      setStatus("");
      if (!started) onFailEarly?.();
    } finally {
      if (!ctrl.signal.aborted && runRef.current === myRun) {
        setStreaming(false);
        abortRef.current = null;
        void qc.invalidateQueries({ queryKey: keys.conversations });
        // 以服务器保存的为准；拿到之前继续显示本地的，避免闪一下
        const cid = ownIdRef.current;
        if (cid) {
          try {
            await qc.fetchQuery({ queryKey: keys.conversation(cid), queryFn: () => api.conversation(cid), staleTime: 0 });
            if (runRef.current === myRun && ownIdRef.current === cid) setLive(null);
          } catch {
            // 拉不到就保留本地显示
          }
        }
      }
    }
  }

  function send(e?: FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || streaming || pending) return;
    const clientId = retryRef.current?.text === text ? retryRef.current.clientId : newClientId();
    retryRef.current = { text, clientId };
    const optimistic: ChatMessage = {
      id: `local-${clientId}`,
      conversationId: id ?? "",
      role: "user",
      blocks: [{ type: "text", text }],
      provider: null,
      clientId,
      createdAt: new Date().toISOString(),
    };
    setDraft("");
    void run(
      [...messages, optimistic],
      (emit, signal) => api.chatSend({ conversationId: id, message: text, clientId }, emit, signal),
      () => {
        // 服务器没收下这条：撤掉本地显示，文字放回输入框
        setLive((prev) => (prev ?? []).filter((m) => m.id !== optimistic.id));
        setDraft((d) => d || text);
      },
    );
  }

  function decide(callId: string, approve: boolean) {
    if (!pending || !id) return;
    const next = { ...decisions, [callId]: approve };
    setDecisions(next);
    // 同一条消息里的待确认操作都选好了才提交
    if (!pending.calls.every((c) => c.id in next)) return;
    const input = {
      conversationId: id,
      messageId: pending.messageId,
      decisions: pending.calls.map((c) => ({ callId: c.id, approve: next[c.id]! })),
    };
    void run(messages, (emit, signal) => api.chatConfirm(input, emit, signal));
  }

  const end = useMutation({
    mutationFn: api.endConversation,
    onSuccess: async (c) => {
      qc.setQueryData(keys.conversation(c.id), (old: typeof detail.data) => (old ? { ...old, ...c } : old));
      setNewConv((n) => (n && n.id === c.id ? c : n));
      setEndedMsg(true);
      await Promise.all([
        qc.invalidateQueries({ queryKey: keys.conversations }),
        qc.invalidateQueries({ queryKey: keys.notes }),
      ]);
    },
  });

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) send();
  }

  if (id && detail.isPending && !live) return <Loading />;
  if (id && detail.isError && !live) {
    return (
      <>
        <BackLink />
        <ErrorText error={chatErrorText(detail.error)} />
      </>
    );
  }

  const ended = conv?.status === "ended";
  const undecided = pending ? pending.calls.filter((c) => !(c.id in decisions)).length : 0;

  return (
    <div>
      {id && <BackLink />}
      <header className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold break-words text-slate-900 dark:text-slate-50">
            {conv ? conv.title || "（无标题）" : "对话"}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {conv
              ? `${ended ? "已结束" : "进行中"} · 开始于 ${fmtDateTime(conv.createdAt)}`
              : "服务器上的人生 agent，读得到你的目标、原则和知识库。新建目标、改权重这类改动会先问你"}
          </p>
        </div>
        {conv && !ended && (
          <Button size="sm" disabled={streaming || end.isPending} onClick={() => end.mutate(conv.id)}>
            {end.isPending ? "结束中…" : "结束对话"}
          </Button>
        )}
      </header>
      <ErrorText error={end.error} />
      {endedMsg && (
        <p className="mb-3 text-sm text-emerald-700 dark:text-emerald-300">
          对话已结束，要点写进了
          <Link to="/notes" className="mx-1 underline">
            Agent 动态
          </Link>
        </p>
      )}

      <div role="log" aria-label="对话内容" aria-busy={streaming} data-testid="chat-thread">
        {messages.length === 0 ? (
          <Empty>想聊什么？比如「今天该先做哪件事」「帮我复盘这周」</Empty>
        ) : (
          <ol className="space-y-4">
            {messages.map((m, i) => (
              <MessageItem
                key={m.id}
                message={m}
                thinking={streaming && i === messages.length - 1 && m.role === "assistant" && m.blocks.length === 0}
                pendingIds={pending?.messageId === m.id ? pending.calls.map((c) => c.id) : []}
                decisions={decisions}
                multi={(pending?.calls.length ?? 0) > 1}
                onDecide={decide}
              />
            ))}
            {streaming && messages[messages.length - 1]?.role !== "assistant" && (
              <li className="text-sm text-slate-500 dark:text-slate-400">思考中…</li>
            )}
          </ol>
        )}
      </div>
      <div ref={endRef} />

      <ErrorText error={error ? chatErrorText(error) : null} />
      {/* 只给读屏念；屏幕上已经有「回复中…」按钮和待确认提示 */}
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>

      {ended ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-400">
          这段对话已结束。
          <Link to="/chat" className="ml-1 text-indigo-700 underline dark:text-indigo-300">
            开始新对话
          </Link>
        </p>
      ) : (
        <form
          aria-label="发送消息"
          onSubmit={send}
          className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-10 mt-4 rounded-xl border border-slate-200 bg-white p-2 shadow-sm md:bottom-4 dark:border-slate-700 dark:bg-slate-900"
        >
          {pending && (
            <p className="mb-2 rounded-lg bg-amber-50 px-2 py-1 text-sm text-amber-900 dark:bg-amber-950/60 dark:text-amber-100">
              {undecided > 0
                ? `上面有 ${undecided} 个操作等你同意或拒绝，确认后 agent 才会继续`
                : "正在提交你的确认…"}
            </p>
          )}
          <label>
            <span className="sr-only">消息</span>
            <textarea
              className={`${inputCls} resize-y`}
              rows={2}
              value={draft}
              placeholder={id ? "继续说…" : "开始一段新对话…"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
          </label>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="hidden text-xs text-slate-500 sm:inline dark:text-slate-400">Ctrl / ⌘ + Enter 发送</span>
            <Button
              type="submit"
              variant="primary"
              className="ml-auto"
              disabled={streaming || !!pending || !draft.trim()}
            >
              {streaming ? "回复中…" : "发送"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/chat" className="mb-2 inline-flex min-h-8 items-center text-sm text-indigo-700 underline md:hidden dark:text-indigo-300">
      ← 全部对话
    </Link>
  );
}

function MessageItem({
  message,
  thinking,
  pendingIds,
  decisions,
  multi,
  onDecide,
}: {
  message: ChatMessage;
  thinking: boolean;
  pendingIds: string[];
  decisions: Record<string, boolean>;
  multi: boolean;
  onDecide: (callId: string, approve: boolean) => void;
}) {
  if (message.role === "user") {
    const text = message.blocks.map((b) => (b.type === "text" ? b.text : "")).join("");
    return (
      <li className="flex justify-end" data-testid="chat-user">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-3 py-2 break-words whitespace-pre-wrap text-white dark:bg-indigo-500 dark:text-slate-950">
          <span className="sr-only">我：</span>
          {text}
        </div>
      </li>
    );
  }
  return (
    <li className="space-y-2" data-testid="chat-assistant">
      <span className="sr-only">Agent：</span>
      {message.blocks.map((b, i) =>
        b.type === "text" ? (
          <Markdown key={i}>{b.text}</Markdown>
        ) : (
          <ToolCard
            key={b.id}
            call={b}
            canDecide={pendingIds.includes(b.id)}
            decision={decisions[b.id]}
            multi={multi}
            onDecide={(approve) => onDecide(b.id, approve)}
          />
        ),
      )}
      {thinking && <p className="text-sm text-slate-500 dark:text-slate-400">思考中…</p>}
    </li>
  );
}

// ---------- 工具调用卡片 ----------

const TOOL_STATUS: Record<ToolCallStatus, { label: string; tone: Tone }> = {
  awaiting_confirm: { label: "等你确认", tone: "amber" },
  running: { label: "执行中", tone: "sky" },
  done: { label: "完成", tone: "green" },
  error: { label: "出错", tone: "red" },
  rejected: { label: "已拒绝", tone: "slate" },
};

const TOOL_LABELS: Record<string, string> = {
  get_overview: "读取总览",
  create_goal: "新建目标",
  update_goal: "修改目标",
  update_doc: "修改文档",
  adjust_progress: "调整进度",
  add_log: "记一条记录",
  save_agent_note: "保存笔记",
  kb_search: "搜索知识库",
  kb_read: "读知识库",
  kb_write: "写知识库",
  kb_list: "列出知识库",
};

function ToolCard({
  call,
  canDecide,
  decision,
  multi,
  onDecide,
}: {
  call: ToolCallBlock;
  canDecide: boolean;
  decision: boolean | undefined;
  multi: boolean;
  onDecide: (approve: boolean) => void;
}) {
  const s = TOOL_STATUS[call.status] ?? { label: call.status, tone: "slate" as Tone };
  const awaiting = call.status === "awaiting_confirm";
  const label = TOOL_LABELS[call.name];
  return (
    <div
      data-testid="tool-call"
      className={`rounded-lg border text-sm ${
        awaiting
          ? "border-amber-400 bg-amber-50/70 dark:border-amber-600 dark:bg-amber-950/40"
          : "border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50"
      }`}
    >
      <details open={awaiting}>
        <summary className="flex min-h-10 cursor-pointer flex-wrap items-center gap-2 px-3 py-2">
          <span aria-hidden="true">⚙</span>
          {label && <span className="font-medium">{label}</span>}
          <code className="font-mono text-xs text-slate-600 dark:text-slate-400">{call.name}</code>
          <Badge tone={s.tone}>{s.label}</Badge>
        </summary>
        <div className="space-y-2 border-t border-slate-200 px-3 py-2 dark:border-slate-700">
          <div>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">输入</p>
            <pre className="mt-1 max-h-60 overflow-auto rounded bg-white p-2 font-mono text-xs whitespace-pre-wrap break-all dark:bg-slate-900">
              {JSON.stringify(call.input, null, 2)}
            </pre>
          </div>
          {call.output !== null && (
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">输出</p>
              <pre className="mt-1 max-h-60 overflow-auto rounded bg-white p-2 font-mono text-xs whitespace-pre-wrap break-words dark:bg-slate-900">
                {call.output}
              </pre>
            </div>
          )}
        </div>
      </details>
      {awaiting && (
        <div className="border-t border-amber-300 px-3 py-2 dark:border-amber-700">
          <p className="text-amber-900 dark:text-amber-100">这是结构性改动，你同意后才会执行。</p>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={!canDecide}
              aria-pressed={multi ? decision === true : undefined}
              aria-label={`同意：${label ?? call.name}`}
              onClick={() => onDecide(true)}
            >
              同意
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={!canDecide}
              aria-pressed={multi ? decision === false : undefined}
              aria-label={`拒绝：${label ?? call.name}`}
              onClick={() => onDecide(false)}
            >
              拒绝
            </Button>
            {multi && decision !== undefined && (
              <span className="self-center text-xs text-slate-600 dark:text-slate-400">已选{decision ? "同意" : "拒绝"}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
