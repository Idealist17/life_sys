// 工具调用卡片：名称、参数、状态、输出；等确认时显示 同意 / 拒绝
import { needsConfirm } from "@life/shared";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ToolCall } from "../lib/chatState.ts";
import { Button, Chip } from "./components.tsx";
import { usePalette } from "./theme.ts";

const STATUS: Record<ToolCall["status"], { label: string; tone: "default" | "success" | "danger" | "warn" }> = {
  awaiting_confirm: { label: "等你确认", tone: "warn" },
  running: { label: "执行中", tone: "default" },
  done: { label: "完成", tone: "success" },
  error: { label: "出错", tone: "danger" },
  rejected: { label: "已拒绝", tone: "default" },
};

function pretty(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

export function ToolCallCard({
  call,
  decision,
  onDecide,
  disabled,
}: {
  call: ToolCall;
  /** 用户在本地已选的决定（多个调用一起确认时） */
  decision?: boolean;
  onDecide?: (approve: boolean) => void;
  disabled?: boolean;
}) {
  const p = usePalette();
  const waiting = call.status === "awaiting_confirm";
  const [open, setOpen] = useState(waiting);
  const s = STATUS[call.status];
  const structural = needsConfirm(call.name, call.input);
  const output = call.output ?? "";

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: waiting ? p.warn : p.border,
        borderRadius: 10,
        padding: 10,
        gap: 6,
        backgroundColor: p.card,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`工具 ${call.name}，${s.label}`}
        onPress={() => setOpen(!open)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 }}
      >
        <Text style={{ flex: 1, color: p.text, fontFamily: "monospace", fontSize: 14 }} numberOfLines={1}>
          {open ? "▾" : "▸"} {call.name}
        </Text>
        {structural ? <Chip label="结构性改动" tone="warn" /> : null}
        <Chip label={s.label} tone={s.tone} />
      </Pressable>
      {open && (
        <>
          <Text selectable style={{ color: p.muted, fontFamily: "monospace", fontSize: 12 }}>
            {pretty(call.input)}
          </Text>
          {output ? (
            <Text selectable style={{ color: p.text, fontSize: 13 }} numberOfLines={12}>
              {output}
            </Text>
          ) : null}
        </>
      )}
      {waiting && onDecide && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button
              title={decision === true ? "已同意" : "同意"}
              variant={decision === true ? "primary" : "secondary"}
              disabled={disabled}
              accessibilityLabel={`同意执行 ${call.name}`}
              onPress={() => onDecide(true)}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              title={decision === false ? "已拒绝" : "拒绝"}
              variant="danger"
              disabled={disabled}
              accessibilityLabel={`拒绝执行 ${call.name}`}
              onPress={() => onDecide(false)}
            />
          </View>
        </View>
      )}
    </View>
  );
}
