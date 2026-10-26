// 情绪/精力折线图，手写 SVG。
// - 两条线共用一条 1-10 的纵轴（同一量纲，不是双轴）
// - 颜色：心情=蓝、精力=橙，深浅模式各自取色，已用 dataviz 校验脚本验证过对比度和色盲区分度
// - 形状也区分：心情圆点、精力方点；线尾直接标注名称；同时有图例
// - 悬停/键盘方向键：十字线 + 提示框列出当天两项数值
// - 没记录的日子线条断开，不做插值；同一天多条取平均
// - 可展开表格视图，SVG 自带 aria 摘要
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { addDays, diffDays, type JournalEntry } from "@life/shared";

interface DayPoint {
  date: string;
  mood: number | null;
  energy: number | null;
  count: number;
}

type SeriesKey = "mood" | "energy";
const SERIES: { key: SeriesKey; label: string; cls: string; shape: "circle" | "square" }[] = [
  { key: "mood", label: "心情", cls: "text-[#2a78d6] dark:text-[#3987e5]", shape: "circle" },
  { key: "energy", label: "精力", cls: "text-[#eb6834] dark:text-[#d95926]", shape: "square" },
];

const H = 220;
const PAD = { top: 12, right: 44, bottom: 26, left: 28 };
const Y_TICKS = [1, 4, 7, 10];

function avg(xs: number[]): number | null {
  return xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null;
}

export function buildDays(entries: JournalEntry[], from: string, to: string): DayPoint[] {
  const byDate = new Map<string, JournalEntry[]>();
  for (const e of entries) {
    if (e.date < from || e.date > to) continue;
    const list = byDate.get(e.date) ?? [];
    list.push(e);
    byDate.set(e.date, list);
  }
  const days: DayPoint[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const list = byDate.get(d) ?? [];
    days.push({
      date: d,
      mood: avg(list.map((e) => e.mood)),
      energy: avg(list.flatMap((e) => (e.energy === null ? [] : [e.energy]))),
      count: list.length,
    });
  }
  return days;
}

function fmtVal(v: number | null): string {
  return v === null ? "—" : String(v);
}

function shortDate(d: string): string {
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.floor(entry.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export function MoodChart({ entries, from, to }: { entries: JournalEntry[]; from: string; to: string }) {
  const days = useMemo(() => buildDays(entries, from, to), [entries, from, to]);
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  // 只有键盘逐日查看时才让读屏念出提示框，指针移动不打扰
  const [viaKeyboard, setViaKeyboard] = useState(false);
  const titleId = useId();
  const descId = useId();

  const n = days.length;
  const plotW = width - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => PAD.top + ((10 - v) / 9) * plotH;

  const recorded = useMemo(() => days.filter((d) => d.mood !== null), [days]);
  const summary = useMemo(() => {
    if (recorded.length === 0) return `${from} 至 ${to} 没有日记记录。`;
    const moods = recorded.map((d) => d.mood!);
    const energies = recorded.flatMap((d) => (d.energy === null ? [] : [d.energy]));
    const parts = [
      `${from} 至 ${to}，共 ${recorded.length} 天有记录。`,
      `心情平均 ${avg(moods)}，最低 ${Math.min(...moods)}，最高 ${Math.max(...moods)}。`,
    ];
    if (energies.length) {
      parts.push(`精力平均 ${avg(energies)}，最低 ${Math.min(...energies)}，最高 ${Math.max(...energies)}。`);
    }
    const last = recorded[recorded.length - 1]!;
    parts.push(`最近一次 ${last.date}：心情 ${fmtVal(last.mood)}，精力 ${fmtVal(last.energy)}。`);
    return parts.join("");
  }, [recorded, from, to]);

  // 把连续有值的天连成一段，缺失处断开
  function segments(key: SeriesKey): string[] {
    const segs: string[] = [];
    let cur: string[] = [];
    days.forEach((d, i) => {
      const v = d[key];
      if (v === null) {
        if (cur.length) segs.push(cur.join(" "));
        cur = [];
      } else {
        cur.push(`${cur.length ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`);
      }
    });
    if (cur.length) segs.push(cur.join(" "));
    return segs;
  }

  // 横轴刻度：约每 60px 一个
  const tickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 60))));
  const xTicks = days.map((d, i) => ({ d, i })).filter(({ i }) => (n - 1 - i) % tickEvery === 0);

  function onPointer(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const i = n <= 1 ? 0 : Math.round(((px - PAD.left) / plotW) * (n - 1));
    setViaKeyboard(false);
    setActive(Math.min(n - 1, Math.max(0, i)));
  }

  function onKey(e: KeyboardEvent<SVGSVGElement>) {
    const cur = active ?? n - 1;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = Math.max(0, cur - 1);
    else if (e.key === "ArrowRight") next = Math.min(n - 1, cur + 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = n - 1;
    else if (e.key === "Escape") {
      setActive(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setViaKeyboard(true);
      setActive(next);
    }
  }

  const activeDay = active !== null ? days[active] : undefined;
  // 线尾直接标注：取每条线最后一个有值的点
  const endLabels = SERIES.map((s) => {
    for (let i = n - 1; i >= 0; i--) {
      const v = days[i]![s.key];
      if (v !== null) return { s, i, v };
    }
    return null;
  }).filter((l) => l !== null);

  return (
    <div>
      <ul className="mb-2 flex gap-4 text-sm text-slate-700 dark:text-slate-300" aria-label="图例">
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <svg width="22" height="10" aria-hidden="true" className={s.cls}>
              <line x1="1" y1="5" x2="21" y2="5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              {s.shape === "circle" ? (
                <circle cx="11" cy="5" r="3.5" fill="currentColor" />
              ) : (
                <rect x="7.5" y="1.5" width="7" height="7" fill="currentColor" />
              )}
            </svg>
            {s.label}
          </li>
        ))}
      </ul>

      <div ref={wrapRef} className="relative">
        <svg
          width={width}
          height={H}
          role="img"
          aria-labelledby={`${titleId} ${descId}`}
          tabIndex={0}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKey}
          onBlur={() => setActive(null)}
          className="block touch-pan-y rounded-lg focus-visible:outline-2 focus-visible:outline-indigo-500"
          data-testid="mood-chart"
        >
          <title id={titleId}>心情与精力曲线</title>
          <desc id={descId}>{summary} 聚焦后可用左右方向键逐日查看。</desc>

          {/* 网格与纵轴：实线细线，退在背景里 */}
          {Y_TICKS.map((t) => (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(t)}
                y2={y(t)}
                className="stroke-slate-200 dark:stroke-slate-800"
                strokeWidth="1"
              />
              <text
                x={PAD.left - 8}
                y={y(t)}
                dy="0.32em"
                textAnchor="end"
                className="fill-slate-500 text-[11px] tabular-nums dark:fill-slate-400"
              >
                {t}
              </text>
            </g>
          ))}
          <line
            x1={PAD.left}
            x2={width - PAD.right}
            y1={PAD.top + plotH}
            y2={PAD.top + plotH}
            className="stroke-slate-300 dark:stroke-slate-700"
            strokeWidth="1"
          />
          {xTicks.map(({ d, i }) => (
            <text
              key={d.date}
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              className="fill-slate-500 text-[11px] tabular-nums dark:fill-slate-400"
            >
              {shortDate(d.date)}
            </text>
          ))}

          {/* 十字线 */}
          {activeDay && active !== null && (
            <line
              x1={x(active)}
              x2={x(active)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth="1"
            />
          )}

          {SERIES.map((s) => (
            <g key={s.key} className={s.cls}>
              {segments(s.key).map((dPath, k) => (
                <path
                  key={k}
                  d={dPath}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {days.map((d, i) => {
                const v = d[s.key];
                if (v === null) return null;
                const isActive = i === active;
                const r = isActive ? 5 : 4;
                // 白/深色描边做 2px 表面环，重叠时也分得开
                return s.shape === "circle" ? (
                  <circle
                    key={d.date}
                    cx={x(i)}
                    cy={y(v)}
                    r={r}
                    fill="currentColor"
                    className="stroke-white dark:stroke-slate-900"
                    strokeWidth="2"
                  />
                ) : (
                  <rect
                    key={d.date}
                    x={x(i) - r}
                    y={y(v) - r}
                    width={r * 2}
                    height={r * 2}
                    fill="currentColor"
                    className="stroke-white dark:stroke-slate-900"
                    strokeWidth="2"
                  />
                );
              })}
            </g>
          ))}

          {/* 线尾直接标注（文字用正文色，不用系列色） */}
          {placeEndLabels(endLabels.map((l) => ({ ...l, py: y(l.v) }))).map((l) => (
            <text
              key={l.s.key}
              x={x(l.i) + 8}
              y={l.py}
              dy="0.32em"
              className="fill-slate-700 text-[11px] font-medium dark:fill-slate-200"
            >
              {l.s.label}
            </text>
          ))}
        </svg>

        {activeDay && active !== null && (
          <div
            aria-live={viaKeyboard ? "polite" : "off"}
            aria-hidden={!viaKeyboard}
            className="pointer-events-none absolute top-1 z-10 min-w-28 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm shadow-md dark:border-slate-700 dark:bg-slate-800"
            style={
              x(active) > width / 2
                ? { right: width - x(active) + 10 }
                : { left: x(active) + 10 }
            }
          >
            <p className="mb-1 text-xs text-slate-600 dark:text-slate-300">
              {activeDay.date}
              {activeDay.count > 1 && `（${activeDay.count} 条平均）`}
            </p>
            {activeDay.count === 0 ? (
              <p className="text-slate-600 dark:text-slate-300">没有记录</p>
            ) : (
              SERIES.map((s) => (
                <p key={s.key} className="flex items-center gap-2">
                  <svg width="12" height="4" aria-hidden="true" className={s.cls}>
                    <line x1="1" y1="2" x2="11" y2="2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                  <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                    {fmtVal(activeDay[s.key])}
                  </span>
                  <span className="text-slate-600 dark:text-slate-300">{s.label}</span>
                </p>
              ))
            )}
          </div>
        )}
      </div>

      <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">{summary}</p>

      <details className="mt-2">
        <summary className="cursor-pointer text-sm font-medium text-indigo-700 dark:text-indigo-300">
          以表格查看数据
        </summary>
        <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">每日心情与精力（同一天多条取平均）</caption>
            <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800">
              <tr>
                <th scope="col" className="px-3 py-1.5 font-medium">
                  日期
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  心情
                </th>
                <th scope="col" className="px-3 py-1.5 text-right font-medium">
                  精力
                </th>
              </tr>
            </thead>
            <tbody>
              {recorded.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3 py-2 text-slate-600 dark:text-slate-400">
                    没有记录
                  </td>
                </tr>
              ) : (
                [...recorded].reverse().map((d) => (
                  <tr key={d.date} className="border-t border-slate-200 dark:border-slate-700">
                    <th scope="row" className="px-3 py-1.5 font-normal tabular-nums">
                      {d.date}
                    </th>
                    <td className="px-3 py-1.5 text-right tabular-nums">{fmtVal(d.mood)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{fmtVal(d.energy)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** 两个线尾标签离得太近时上下拉开，保证不重叠 */
function placeEndLabels<T extends { py: number }>(labels: T[]): T[] {
  if (labels.length !== 2) return labels;
  const [a, b] = labels as [T, T];
  const gap = 14;
  if (Math.abs(a.py - b.py) >= gap) return labels;
  const mid = (a.py + b.py) / 2;
  const aTop = a.py <= b.py;
  return [
    { ...a, py: mid + (aTop ? -gap / 2 : gap / 2) },
    { ...b, py: mid + (aTop ? gap / 2 : -gap / 2) },
  ];
}

/** 区间天数（含两端） */
export function spanDays(from: string, to: string): number {
  return diffDays(from, to) + 1;
}
