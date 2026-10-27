// 根布局：分享 intent → react-query → 会话 → 主题 → 页面栈
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { ShareIntentProvider } from "expo-share-intent";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useState } from "react";
import { useColorScheme } from "react-native";
import { ApiError } from "../lib/api.ts";
import { SessionProvider } from "../session.tsx";
import { dark, light } from "../ui/theme.ts";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // 401 / 4xx 不重试
        retry: (count, e) => !(e instanceof ApiError && e.status < 500) && count < 2,
      },
    },
  });
}

export default function RootLayout() {
  const [qc] = useState(makeQueryClient);
  const scheme = useColorScheme();
  const p = scheme === "dark" ? dark : light;
  const navTheme = scheme === "dark" ? DarkTheme : DefaultTheme;

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(p.bg);
  }, [p.bg]);

  return (
    <ShareIntentProvider options={{ resetOnBackground: false }}>
      <QueryClientProvider client={qc}>
        <SessionProvider>
          <ThemeProvider
            value={{
              ...navTheme,
              colors: { ...navTheme.colors, primary: p.primary, background: p.bg, card: p.card, text: p.text, border: p.border },
            }}
          >
            <StatusBar style={scheme === "dark" ? "light" : "dark"} />
            <Stack screenOptions={{ headerTitleStyle: { fontSize: 17 } }}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="settings" options={{ title: "设置" }} />
              <Stack.Screen name="kb/file" options={{ title: "知识库" }} />
              <Stack.Screen name="chat/[id]" options={{ title: "对话" }} />
            </Stack>
          </ThemeProvider>
        </SessionProvider>
      </QueryClientProvider>
    </ShareIntentProvider>
  );
}
