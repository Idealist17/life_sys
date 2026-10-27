// 今日：每日任务一键打卡、快速记录、今日记录
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type { DailyTask, GoalNode, GoalView, LogEntry } from "@life/shared";
import { hhmm, keys } from "../../lib/format.ts";
import { newClientId } from "../../lib/ids.ts";
import { sendOrQueue } from "../../lib/queue.ts";
import { todayFor, useApi, useSession } from "../../session.tsx";
import { Button, Card, Chip, Empty, ErrorText, Field, Input, Loading, Notice, Screen, Section, T } from "../../ui/components.tsx";
import { usePalette } from "../../ui/theme.ts";

const overviewKey = keys.overview;

const PERIOD = { day: "今天", week: "本周" } as const;

export default function TodayScreen() {
  const api = useApi();
  const { setMe, queueItems } = useSession();
  const overview = useQuery({
    queryKey: overviewKey,
    queryFn: api.overview,
    refetchInterval: (q) => (q.state.data?.todayLogs.some((l) => l.analysisStatus === "pending") ? 5000 : false),
  });
  const me = overview.data?.me;
  useEffect(() => {
    if (me) setMe(me);
    // setMe 稳定性无所谓，只在 me 变化时写
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.today, me?.machine.id]);

  if (overview.isPending) return <Loading />;
  const pendingLogs = queueItems.filter((i) => i.kind === "log");
  if (overview.isError) {
    return (
      <Screen refreshing={overview.isRefetching} onRefresh={() => void overview.refetch()}>
        <ErrorText error={overview.error} />
        {pendingLogs.length > 0 && <Notice>{pendingLogs.length} 条记录等联网后补发</Notice>}
        <QuickLog goals={[]} today={undefined} />
      </Screen>
    );
  }
  const o = overview.data;

  return (
    <Screen refreshing={overview.isRefetching} onRefresh={() => void overview.refetch()}>
      <T muted>
        {o.me.today} · {o.me.machine.name}
      </T>
      {pendingLogs.length > 0 && <Notice>{pendingLogs.length} 条记录等联网后补发</Notice>}

      <Section title="每日任务">
        {o.todayTasks.length === 0 ? (
          <Empty>今天没有任务。在网页的「目标」里添加习惯型或带计划日期的一次性细分目标。</Empty>
        ) : (
          o.todayTasks.map((t) => <TaskRow key={t.goalId} task={t} today={o.me.today} />)
        )}
      </Section>

      <Section title="快速记录">
        <QuickLog goals={o.goals} today={o.me.today} />
      </Section>

      <Section title={`今日记录（${o.todayLogs.length}）`}>
        {o.todayLogs.length === 0 ? <Empty>今天还没有记录</Empty> : o.todayLogs.map((l) => <LogRow key={l.id} log={l} goals={o.goals} />)}
      </Section>
    </Screen>
  );
}

function TaskRow({ task, today }: { task: DailyTask; today: string }) {
  const api = useApi();
  const { queue } = useSession();
  const qc = useQueryClient();
  const p = usePalette();
  const [queued, setQueued] = useState(false);
  const check = useMutation({
    mutationFn: () =>
      sendOrQueue(api, queue, {
        kind: "log",
        input: {
          goalId: task.goalId,
          amount: 1,
          date: today,
          content: task.kind === "habit" ? `打卡：${task.title}` : `完成：${task.title}`,
          clientId: newClientId(),
        },
      }),
    onSuccess: (r) => {
      if (r === "queued") setQueued(true);
      else void qc.invalidateQueries({ queryKey: overviewKey });
    },
  });
  const target = task.targetCount ?? 1;
  const done = task.done || (task.kind === "one_time" && (queued || check.isSuccess));
  const label = task.kind === "habit" ? (task.done ? "再打一次" : "打卡") : done ? "已完成" : "完成";

  return (
    <Card style={done ? { borderColor: p.success, backgroundColor: p.successBg } : undefined}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <T bold>{task.title}</T>
          <T muted size={13}>
            {task.parentTitle}
            {task.kind === "habit" && task.period ? ` · ${PERIOD[task.period]} ${task.doneCount}/${target}` : ""}
            {task.overdue ? ` · 已逾期（计划 ${task.plannedDate}）` : ""}
          </T>
          {queued && <T size={13} color={p.warn}>已存到本地，联网后补发</T>}
          <ErrorText error={check.error} />
        </View>
        <Button
          small
          title={label}
          variant={done ? "secondary" : "primary"}
          disabled={task.kind === "one_time" && done}
          loading={check.isPending}
          accessibilityLabel={`${label}：${task.title}`}
          onPress={() => check.mutate()}
        />
      </View>
    </Card>
  );
}

/** 细分目标（叶子）里能记录的 */
function leafGoals(goals: GoalNode[]): (GoalView & { parentTitle: string })[] {
  return goals
    .filter((g) => g.status === "active")
    .flatMap((g) => g.children.filter((c) => c.status === "active").map((c) => ({ ...c, parentTitle: g.title })));
}

function QuickLog({ goals, today }: { goals: GoalNode[]; today: string | undefined }) {
  const api = useApi();
  const { queue, me } = useSession();
  const qc = useQueryClient();
  const p = usePalette();
  const [content, setContent] = useState("");
  const [goalId, setGoalId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [minutes, setMinutes] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const leaves = useMemo(() => leafGoals(goals), [goals]);
  const goal = leaves.find((g) => g.id === goalId);

  const create = useMutation({
    mutationFn: (input: Parameters<typeof api.createLog>[0] & { clientId: string }) =>
      sendOrQueue(api, queue, { kind: "log", input }),
    onSuccess: (r) => {
      setContent("");
      setAmount("");
      setMinutes("");
      setGoalId(null);
      setMsg(r === "queued" ? "离线，已存到本地，联网后补发" : "已记录");
      if (r === "sent") void qc.invalidateQueries({ queryKey: overviewKey });
    },
  });

  function submit() {
    setMsg(null);
    const text = content.trim();
    if (!text) return setFormError("写下做了什么");
    const num = (s: string) => (s.trim() === "" ? null : Number(s));
    const a = num(amount);
    const m = num(minutes);
    if ((a !== null && !Number.isFinite(a)) || (m !== null && (!Number.isInteger(m) || m < 0))) {
      return setFormError("数量和用时必须是数字");
    }
    setFormError(null);
    create.mutate({
      content: text,
      goalId,
      // 一次性和习惯型不填数量按 1 算
      amount: a ?? (goal && goal.kind !== "cumulative" ? 1 : null),
      minutes: m,
      // 拿不到概览（离线）时按缓存的时区自己算
      date: today ?? todayFor(me),
      clientId: newClientId(),
    });
  }

  return (
    <Card>
      <Input label="做了什么" multiline value={content} onChangeText={setContent} placeholder="例如：读完第三章，做了笔记" />
      {leaves.length > 0 && (
        <Field label="对应的细分目标（可选，不选服务器会尝试匹配）">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {leaves.map((g) => (
              <Chip key={g.id} label={g.title} selected={g.id === goalId} onPress={() => setGoalId(g.id === goalId ? null : g.id)} />
            ))}
          </View>
        </Field>
      )}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Field
            label={goal?.kind === "cumulative" && goal.unit ? `数量（${goal.unit}）` : "数量"}
            hint={goal?.kind === "cumulative" ? `当前 ${goal.currentValue}/${goal.targetValue ?? "?"}，填本次增量` : undefined}
          >
            <Input label="数量" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="用时（分钟）">
            <Input label="用时（分钟）" keyboardType="number-pad" value={minutes} onChangeText={setMinutes} />
          </Field>
        </View>
      </View>
      <ErrorText error={formError ?? create.error} />
      {msg && <T size={14} color={msg.startsWith("离线") ? p.warn : p.success}>{msg}</T>}
      <Button title="记录" onPress={submit} loading={create.isPending} />
    </Card>
  );
}

const ANALYSIS = { pending: "分析中", done: "", skipped: "", failed: "分析失败" } as const;

function LogRow({ log, goals }: { log: LogEntry; goals: GoalNode[] }) {
  const p = usePalette();
  const [open, setOpen] = useState(false);
  const goalTitle = useMemo(() => {
    for (const g of goals) {
      if (g.id === log.goalId) return g.title;
      const c = g.children.find((x) => x.id === log.goalId);
      if (c) return `${g.title} / ${c.title}`;
    }
    return null;
  }, [goals, log.goalId]);
  const time = hhmm(log.createdAt);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`记录：${log.content}`} onPress={() => setOpen(!open)}>
      <Card>
        <T numberOfLines={open ? undefined : 3}>{log.content}</T>
        <T muted size={13}>
          {[
            goalTitle,
            log.amount !== null ? `+${log.amount}` : null,
            log.minutes ? `${log.minutes} 分钟` : null,
            `来自 ${log.machineName}`,
            ANALYSIS[log.analysisStatus] || null,
          ]
            .filter(Boolean)
            .join(" · ")}
          {time ? ` · ${time}` : ""}
        </T>
        {open && log.analysis?.summary ? <T size={13} color={p.muted}>分析：{log.analysis.summary}</T> : null}
      </Card>
    </Pressable>
  );
}
