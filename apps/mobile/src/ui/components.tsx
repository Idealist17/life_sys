// 通用界面组件。触控区域不小于 44dp，所有按钮带 accessibilityRole / accessibilityLabel。
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { errorMessage } from "../lib/api.ts";
import { usePalette } from "./theme.ts";

export function Screen({
  children,
  refreshing,
  onRefresh,
  keyboardShouldPersistTaps = "handled",
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  keyboardShouldPersistTaps?: "handled" | "always" | "never";
}) {
  const p = usePalette();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: p.bg }}
      contentContainerStyle={styles.screen}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      refreshControl={
        onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} colors={[p.primary]} /> : undefined
      }
    >
      {children}
    </ScrollView>
  );
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  const p = usePalette();
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: p.text }]}>
          {title}
        </Text>
        {right}
      </View>
      {children}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const p = usePalette();
  return <View style={[styles.card, { backgroundColor: p.card, borderColor: p.border }, style]}>{children}</View>;
}

export function T({
  children,
  muted,
  size = 15,
  bold,
  color,
  selectable,
  numberOfLines,
}: {
  children: ReactNode;
  muted?: boolean;
  size?: number;
  bold?: boolean;
  color?: string;
  selectable?: boolean;
  numberOfLines?: number;
}) {
  const p = usePalette();
  return (
    <Text
      selectable={selectable}
      numberOfLines={numberOfLines}
      style={{ color: color ?? (muted ? p.muted : p.text), fontSize: size, fontWeight: bold ? "600" : "400", lineHeight: size * 1.45 }}
    >
      {children}
    </Text>
  );
}

export function Button({
  title,
  onPress,
  variant = "primary",
  disabled,
  loading,
  small,
  accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
  accessibilityLabel?: string;
}) {
  const p = usePalette();
  const bg = variant === "primary" ? p.primary : "transparent";
  const fg = variant === "primary" ? p.onPrimary : variant === "danger" ? p.danger : p.text;
  const border = variant === "primary" ? p.primary : variant === "danger" ? p.danger : p.border;
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: bg, borderColor: border, opacity: off ? 0.5 : pressed ? 0.75 : 1 },
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={{ color: fg, fontSize: small ? 14 : 16, fontWeight: "600" }}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const p = usePalette();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: p.text, fontSize: 14, fontWeight: "500" }}>{label}</Text>
      {children}
      {hint ? <Text style={{ color: p.muted, fontSize: 13 }}>{hint}</Text> : null}
    </View>
  );
}

export function Input(props: TextInputProps & { label: string }) {
  const p = usePalette();
  const { label, style, multiline, ...rest } = props;
  return (
    <TextInput
      accessibilityLabel={label}
      placeholderTextColor={p.muted}
      multiline={multiline}
      textAlignVertical={multiline ? "top" : "center"}
      style={[
        styles.input,
        multiline && { minHeight: 88 },
        { backgroundColor: p.inputBg, borderColor: p.border, color: p.text },
        style,
      ]}
      {...rest}
    />
  );
}

export function Chip({
  label,
  selected,
  onPress,
  tone,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  tone?: "default" | "success" | "danger" | "warn";
}) {
  const p = usePalette();
  const color = tone === "success" ? p.success : tone === "danger" ? p.danger : tone === "warn" ? p.warn : selected ? p.onPrimary : p.text;
  const content = (
    <Text style={{ color, fontSize: 13, fontWeight: "500" }} numberOfLines={1}>
      {label}
    </Text>
  );
  const style = [
    styles.chip,
    { borderColor: tone && tone !== "default" ? color : selected ? p.primary : p.border, backgroundColor: selected ? p.primary : "transparent" },
  ];
  if (!onPress) return <View style={style}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => [...style, { minHeight: 36, opacity: pressed ? 0.75 : 1 }]}
    >
      {content}
    </Pressable>
  );
}

/** 1-10 打分 */
export function ScoreRow({
  label,
  value,
  onChange,
  allowClear,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  allowClear?: boolean;
}) {
  const p = usePalette();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 6 }}>
      <Text style={{ color: p.text, fontSize: 14, fontWeight: "500" }}>
        {label}
        {value ? `：${value}` : ""}
      </Text>
      <View style={styles.scoreGrid}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
          const on = value === n;
          return (
            <Pressable
              key={n}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${label} ${n} 分`}
              onPress={() => onChange(on && allowClear ? null : n)}
              style={[
                styles.score,
                { borderColor: on ? p.primary : p.border, backgroundColor: on ? p.primary : p.inputBg },
              ]}
            >
              <Text style={{ color: on ? p.onPrimary : p.text, fontSize: 16, fontWeight: "600" }}>{n}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function Loading() {
  const p = usePalette();
  return (
    <View style={styles.center}>
      <ActivityIndicator color={p.primary} accessibilityLabel="加载中" />
    </View>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  const p = usePalette();
  if (!error) return null;
  return (
    <Text accessibilityRole="alert" style={{ color: p.danger, fontSize: 14 }}>
      {typeof error === "string" ? error : errorMessage(error)}
    </Text>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  const p = usePalette();
  return <Text style={{ color: p.muted, fontSize: 14, paddingVertical: 8 }}>{children}</Text>;
}

/** 有待发送的离线记录时显示 */
export function Notice({ children, tone = "warn" }: { children: ReactNode; tone?: "warn" | "success" }) {
  const p = usePalette();
  const c = tone === "warn" ? p.warn : p.success;
  return (
    <View accessibilityRole="alert" style={[styles.notice, { borderColor: c }]}>
      <Text style={{ color: c, fontSize: 14 }}>{children}</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { padding: 16, gap: 20, paddingBottom: 48 },
  section: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  sectionTitle: { fontSize: 18, fontWeight: "700" },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, gap: 10 },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonSmall: { minHeight: 36, paddingHorizontal: 12 },
  input: { minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, justifyContent: "center", maxWidth: 220 },
  scoreGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  score: { width: 48, height: 44, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  notice: { borderWidth: 1, borderRadius: 10, padding: 10 },
});
