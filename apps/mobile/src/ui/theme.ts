// 浅色 / 深色配色。颜色对比度按 WCAG AA 选（正文 ≥ 4.5:1）。
import { useColorScheme } from "react-native";

export interface Palette {
  bg: string;
  card: string;
  border: string;
  text: string;
  muted: string;
  primary: string;
  onPrimary: string;
  danger: string;
  success: string;
  successBg: string;
  warn: string;
  highlight: string;
  inputBg: string;
}

export const light: Palette = {
  bg: "#f8fafc",
  card: "#ffffff",
  border: "#cbd5e1",
  text: "#0f172a",
  muted: "#475569",
  primary: "#4338ca",
  onPrimary: "#ffffff",
  danger: "#b91c1c",
  success: "#047857",
  successBg: "#ecfdf5",
  warn: "#b45309",
  highlight: "#fde68a",
  inputBg: "#ffffff",
};

export const dark: Palette = {
  bg: "#020617",
  card: "#0f172a",
  border: "#334155",
  text: "#f1f5f9",
  muted: "#94a3b8",
  primary: "#a5b4fc",
  onPrimary: "#0f172a",
  danger: "#fca5a5",
  success: "#6ee7b7",
  successBg: "#022c22",
  warn: "#fcd34d",
  highlight: "#854d0e",
  inputBg: "#1e293b",
};

export function usePalette(): Palette {
  return useColorScheme() === "dark" ? dark : light;
}
