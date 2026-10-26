import type { GoalNode } from "@life/shared";
import { KIND_LABELS } from "../lib/format.ts";
import { inputCls } from "./ui.tsx";

/** 细分目标下拉框，按大目标分组。value 为空串表示不关联 */
export function GoalSelect({
  goals,
  value,
  onChange,
  emptyLabel = "不关联目标",
  keepId,
}: {
  goals: GoalNode[];
  value: string;
  onChange: (id: string) => void;
  emptyLabel?: string;
  /** 即使不是进行中也要显示的子目标（编辑旧记录时） */
  keepId?: string | null;
}) {
  const groups = goals
    .filter((p) => p.status === "active" || p.children.some((c) => c.id === keepId))
    .map((p) => ({
      parent: p,
      children: p.children.filter((c) => c.id === keepId || c.status === "active"),
    }))
    .filter((g) => g.children.length > 0);

  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {groups.map(({ parent, children }) => (
        <optgroup key={parent.id} label={parent.title}>
          {children.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}（{c.kind ? KIND_LABELS[c.kind] : "子目标"}）
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
