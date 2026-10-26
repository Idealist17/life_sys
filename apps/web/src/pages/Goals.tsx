// 目标：四象限看板（可拖动）/ 列表，新建大目标，按状态筛选
import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  MeasuringStrategy,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import {
  QUADRANT_LABELS,
  URGENT_WITHIN_DAYS,
  createGoalInput,
  diffDays,
  quadrantFlags,
  quadrantOf,
  type GoalNode,
  type GoalStatus,
  type Quadrant,
} from "@life/shared";
import { api } from "../api.ts";
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  ErrorText,
  Field,
  LiveMessage,
  Loading,
  PageTitle,
  ProgressBar,
  inputCls,
} from "../components/ui.tsx";
import { GOAL_STATUS_LABELS, dueText } from "../lib/format.ts";
import { invalidateProgress, keys, useToday } from "../lib/queries.ts";

const QUADRANTS: Quadrant[] = ["Q1", "Q2", "Q3", "Q4"];
const QUADRANT_STYLES: Record<Quadrant, string> = {
  Q1: "border-rose-300 dark:border-rose-800",
  Q2: "border-indigo-300 dark:border-indigo-800",
  Q3: "border-amber-300 dark:border-amber-800",
  Q4: "border-slate-300 dark:border-slate-700",
};

type StatusFilter = GoalStatus | "all";
type View = "board" | "list";

/** 截止日期在 7 天内（含已过期）且没勾"紧急"：仍按紧急算 */
function dueForcesUrgent(g: Pick<GoalNode, "urgent" | "dueDate">, today: string): boolean {
  return !g.urgent && !!g.dueDate && diffDays(today, g.dueDate) <= URGENT_WITHIN_DAYS;
}

export function GoalsPage() {
  const [status, setStatus] = useState<StatusFilter>("active");
  const [view, setView] = useState<View>(() =>
    localStorage.getItem("goals-view") === "list" ? "list" : "board",
  );
  const [showCreate, setShowCreate] = useState(false);
  const [message, setMessage] = useState("");
  const today = useToday();
  const qc = useQueryClient();
  const queryKey = keys.goals(status);
  const goals = useQuery({
    queryKey,
    queryFn: () => api.goals(status === "all" ? undefined : status),
  });

  const move = useMutation({
    mutationFn: ({ goal, to }: { goal: GoalNode; to: Quadrant }) => api.updateGoal(goal.id, quadrantFlags(to)),
    onMutate: async ({ goal, to }) => {
      await qc.cancelQueries({ queryKey: keys.goals() });
      const snapshot = qc.getQueriesData<GoalNode[]>({ queryKey: keys.goals() });
      const flags = quadrantFlags(to);
      const q = quadrantOf({ ...flags, dueDate: goal.dueDate }, today);
      qc.setQueriesData<GoalNode[]>({ queryKey: keys.goals() }, (old) =>
        old?.map((g) => (g.id === goal.id ? { ...g, ...flags, quadrant: q } : g)),
      );
      if (q !== to) {
        setMessage(
          `「${goal.title}」截止日期在 ${URGENT_WITHIN_DAYS} 天内，仍算紧急，留在 ${q} ${QUADRANT_LABELS[q].title}。`,
        );
      } else {
        setMessage(`已把「${goal.title}」移到 ${to} ${QUADRANT_LABELS[to].title}。`);
      }
      return { snapshot };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.snapshot ?? []) qc.setQueryData(key, data);
      setMessage("");
    },
    onSettled: () => invalidateProgress(qc),
  });

  function moveGoal(goal: GoalNode, to: Quadrant) {
    if (goal.quadrant === to && quadrantFlags(to).urgent === goal.urgent) return;
    move.mutate({ goal, to });
  }

  function changeView(v: View) {
    setView(v);
    localStorage.setItem("goals-view", v);
  }

  return (
    <>
      <PageTitle sub="大目标按重要/紧急分进四个象限；截止日期在 7 天内的目标自动算紧急">目标</PageTitle>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="状态" className="w-32">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            {(["active", "paused", "done", "dropped"] as const).map((s) => (
              <option key={s} value={s}>
                {GOAL_STATUS_LABELS[s]}
              </option>
            ))}
            <option value="all">全部</option>
          </select>
        </Field>
        <div role="group" aria-label="视图" className="flex rounded-lg border border-slate-300 p-0.5 dark:border-slate-600">
          {(
            [
              ["board", "四象限"],
              ["list", "列表"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => changeView(v)}
              className={`min-h-9 rounded-md px-3 text-sm font-medium ${
                view === v
                  ? "bg-indigo-600 text-white dark:bg-indigo-400 dark:text-slate-950"
                  : "text-slate-700 dark:text-slate-300"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <Button variant="primary" className="ml-auto" aria-expanded={showCreate} onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? "收起" : "新建目标"}
        </Button>
      </div>

      {showCreate && <CreateGoalForm onDone={() => setShowCreate(false)} />}

      <LiveMessage>{message}</LiveMessage>
      <ErrorText error={move.error} />

      {goals.isPending ? (
        <Loading />
      ) : goals.isError ? (
        <ErrorText error={goals.error} />
      ) : goals.data.length === 0 ? (
        <Empty>没有{status === "all" ? "" : GOAL_STATUS_LABELS[status]}的目标</Empty>
      ) : view === "board" ? (
        <Board goals={goals.data} today={today} onMove={moveGoal} />
      ) : (
        <GoalList goals={goals.data} today={today} onMove={moveGoal} />
      )}
    </>
  );
}

// ---------- 看板 ----------

// 鼠标/触摸：指针落在哪个象限就是哪个。
// 键盘拖动没有指针坐标：取和卡片重叠面积最大的象限。不能用最近中心，
// 否则象限很高时，排在底部的卡片会离下一个象限的中心更近，一拿起来就算在下一个象限上。
const collision: CollisionDetection = (args) => {
  if (args.pointerCoordinates) {
    const hits = pointerWithin(args);
    if (hits.length > 0) return hits;
  }
  const overlaps = rectIntersection(args);
  return overlaps.length > 0 ? overlaps : closestCenter(args);
};

/** 键盘拖动：方向键直接跳到相邻象限的中心 */
const quadrantKeyboardCoordinates: KeyboardCoordinateGetter = (event, { currentCoordinates, context }) => {
  const dirs: Record<string, [number, number]> = {
    ArrowRight: [1, 0],
    ArrowLeft: [-1, 0],
    ArrowDown: [0, 1],
    ArrowUp: [0, -1],
  };
  const dir = dirs[event.code];
  const rect = context.collisionRect;
  if (!dir || !rect) return undefined;
  event.preventDefault();
  // 方向从卡片当前所在象限的中心算起，并跳过当前象限本身；
  // 否则象限里排在下面的卡片按“上”会先跳到自己象限的中心，看起来没动
  const currentId = context.over?.id;
  const currentRect = currentId !== undefined ? context.droppableRects.get(currentId) : undefined;
  const cx = currentRect ? currentRect.left + currentRect.width / 2 : currentCoordinates.x + rect.width / 2;
  const cy = currentRect ? currentRect.top + currentRect.height / 2 : currentCoordinates.y + rect.height / 2;
  let best: { x: number; y: number } | null = null;
  let bestDist = Infinity;
  for (const [id, r] of context.droppableRects) {
    if (id === currentId) continue;
    const tx = r.left + r.width / 2;
    const ty = r.top + r.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    if (dx * dir[0] + dy * dir[1] <= 20) continue; // 不在这个方向上
    const dist = Math.hypot(dx, dy);
    if (dist < bestDist) {
      bestDist = dist;
      best = { x: tx, y: ty };
    }
  }
  if (!best) return currentCoordinates;
  return { x: best.x - rect.width / 2, y: best.y - rect.height / 2 };
};

function makeAnnouncements(goals: GoalNode[]): Announcements {
  const title = (id: string | number) => goals.find((g) => g.id === id)?.title ?? "目标";
  const qName = (id: string | number | undefined) =>
    id && id in QUADRANT_LABELS ? `${id} ${QUADRANT_LABELS[id as Quadrant].title}` : "象限外";
  return {
    onDragStart: ({ active }) => `开始拖动「${title(active.id)}」。用方向键切换象限，空格或回车放下，Esc 取消。`,
    onDragOver: ({ active, over }) => `「${title(active.id)}」在 ${qName(over?.id)} 上方`,
    onDragEnd: ({ active, over }) =>
      over ? `「${title(active.id)}」放到了 ${qName(over.id)}` : `「${title(active.id)}」没有放进任何象限`,
    onDragCancel: ({ active }) => `取消拖动「${title(active.id)}」`,
  };
}

function Board({
  goals,
  today,
  onMove,
}: {
  goals: GoalNode[];
  today: string;
  onMove: (g: GoalNode, q: Quadrant) => void;
}) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: quadrantKeyboardCoordinates }),
  );

  function onDragEnd(e: DragEndEvent) {
    const goal = goals.find((g) => g.id === e.active.id);
    const to = e.over?.id as Quadrant | undefined;
    if (goal && to && QUADRANTS.includes(to)) onMove(goal, to);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      // 只有 4 个象限，拖动中一直重新测量：页面自动滚动后位置不会过时
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements: makeAnnouncements(goals),
        screenReaderInstructions: {
          draggable: "按空格或回车拿起目标，用方向键切换象限，再按空格或回车放下，Esc 取消。也可以用卡片上的“移到象限”下拉框。",
        },
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {QUADRANTS.map((q) => (
          <QuadrantZone key={q} q={q} goals={goals.filter((g) => g.quadrant === q)} today={today} onMove={onMove} />
        ))}
      </div>
    </DndContext>
  );
}

function QuadrantZone({
  q,
  goals,
  today,
  onMove,
}: {
  q: Quadrant;
  goals: GoalNode[];
  today: string;
  onMove: (g: GoalNode, q: Quadrant) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: q });
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={`zone-${q}`}
      data-testid={`quadrant-${q}`}
      className={`min-h-40 rounded-xl border-2 p-3 transition-colors ${QUADRANT_STYLES[q]} ${
        isOver ? "bg-indigo-50 dark:bg-indigo-950/50" : "bg-white/60 dark:bg-slate-900/60"
      }`}
    >
      <h2 id={`zone-${q}`} className="mb-2 flex items-baseline gap-2">
        <span className="font-bold">
          {q} {QUADRANT_LABELS[q].title}
        </span>
        <span className="text-sm text-slate-600 dark:text-slate-400">
          {QUADRANT_LABELS[q].hint} · {goals.length}
        </span>
      </h2>
      {goals.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">拖到这里</p>
      ) : (
        <ul className="space-y-2">
          {goals.map((g) => (
            <DraggableGoalCard key={g.id} goal={g} today={today} onMove={onMove} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DraggableGoalCard({
  goal,
  today,
  onMove,
}: {
  goal: GoalNode;
  today: string;
  onMove: (g: GoalNode, q: Quadrant) => void;
}) {
  const { setNodeRef, attributes, listeners, transform, isDragging } = useDraggable({ id: goal.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform) }}
      className={`relative ${isDragging ? "z-30 opacity-90 shadow-lg" : ""}`}
    >
      <GoalCard
        goal={goal}
        today={today}
        onMove={onMove}
        handle={
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`拖动「${goal.title}」到其他象限`}
            className="flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 active:cursor-grabbing dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ⠿
            </span>
          </button>
        }
      />
    </li>
  );
}

function GoalCard({
  goal,
  today,
  onMove,
  handle,
}: {
  goal: GoalNode;
  today: string;
  onMove: (g: GoalNode, q: Quadrant) => void;
  handle?: ReactNode;
}) {
  const liveChildren = goal.children.filter((c) => c.status !== "dropped").length;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <Link
            to={`/goals/${goal.id}`}
            className="font-semibold text-slate-900 hover:text-indigo-700 hover:underline dark:text-slate-100 dark:hover:text-indigo-300"
          >
            {goal.title}
          </Link>
          {goal.status !== "active" && (
            <span className="ml-2">
              <Badge>{GOAL_STATUS_LABELS[goal.status]}</Badge>
            </span>
          )}
        </div>
        {handle}
      </div>
      <div className="mt-2">
        <ProgressBar value={goal.progress} label={`${goal.title} 进度`} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
        <span>{liveChildren > 0 ? `${liveChildren} 个细分目标` : "没有细分目标"}</span>
        {goal.dueDate && (
          <span>
            截止 {goal.dueDate}（{dueText(goal.dueDate, today)}）
          </span>
        )}
      </div>
      {dueForcesUrgent(goal, today) && (
        <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">
          截止日期在 {URGENT_WITHIN_DAYS} 天内，自动算紧急；拖到“不紧急”象限也会留在紧急一侧。
        </p>
      )}
      <label className="mt-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
        <span>移到象限</span>
        <select
          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          value={goal.quadrant}
          aria-label={`把「${goal.title}」移到象限`}
          onChange={(e) => onMove(goal, e.target.value as Quadrant)}
        >
          {QUADRANTS.map((q) => (
            <option key={q} value={q}>
              {q} {QUADRANT_LABELS[q].title}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

// ---------- 列表 ----------

function GoalList({
  goals,
  today,
  onMove,
}: {
  goals: GoalNode[];
  today: string;
  onMove: (g: GoalNode, q: Quadrant) => void;
}) {
  const sorted = [...goals].sort((a, b) => a.quadrant.localeCompare(b.quadrant));
  return (
    <ul className="space-y-2" aria-label="目标列表">
      {sorted.map((g) => (
        <li key={g.id} className="flex gap-2">
          <span className="pt-3">
            <Badge tone={g.quadrant === "Q1" ? "red" : g.quadrant === "Q2" ? "indigo" : g.quadrant === "Q3" ? "amber" : "slate"}>
              {g.quadrant}
            </Badge>
          </span>
          <div className="flex-1">
            <GoalCard goal={g} today={today} onMove={onMove} />
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------- 新建 ----------

function CreateGoalForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [important, setImportant] = useState(true);
  const [urgent, setUrgent] = useState(false);
  const [dueDate, setDueDate] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: api.createGoal,
    onSuccess: async () => {
      await invalidateProgress(qc);
      onDone();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = createGoalInput.safeParse({
      title: title.trim(),
      description,
      important,
      urgent,
      dueDate: dueDate || null,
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
      <form onSubmit={submit} className="space-y-3" aria-label="新建目标">
        <Field label="标题">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="描述（可选，支持 Markdown）">
          <textarea className={inputCls} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-x-6">
          <Checkbox label="重要" checked={important} onChange={setImportant} />
          <Checkbox label="紧急" checked={urgent} onChange={setUrgent} />
        </div>
        <Field label="截止日期（可选）" hint={`距截止 ${URGENT_WITHIN_DAYS} 天内会自动算紧急`}>
          <input type="date" className={inputCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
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
