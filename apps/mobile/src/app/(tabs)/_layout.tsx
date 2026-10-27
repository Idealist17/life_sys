// 底部标签：今日 / 投喂 / 知识库 / 对话 / 日记。没配置服务器时先去设置。
import { Redirect, Tabs, useRouter } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { useEffect } from "react";
import { Pressable, Text } from "react-native";
import { useSession } from "../../session.tsx";
import { Loading } from "../../ui/components.tsx";
import { usePalette } from "../../ui/theme.ts";

function SettingsButton() {
  const router = useRouter();
  const p = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="设置"
      hitSlop={10}
      onPress={() => router.push("/settings")}
      style={{ paddingHorizontal: 16, minHeight: 44, justifyContent: "center" }}
    >
      <Text style={{ color: p.primary, fontSize: 15, fontWeight: "600" }}>设置</Text>
    </Pressable>
  );
}

export default function TabsLayout() {
  const { ready, config } = useSession();
  const { hasShareIntent } = useShareIntentContext();
  const router = useRouter();
  const p = usePalette();

  // 从系统分享菜单进来：切到投喂页（投喂页自己读取并清掉分享内容）
  useEffect(() => {
    if (ready && config && hasShareIntent) router.navigate("/inbox");
  }, [ready, config, hasShareIntent, router]);

  if (!ready) return <Loading />;
  if (!config) return <Redirect href="/settings" />;

  return (
    <Tabs
      screenOptions={{
        headerRight: () => <SettingsButton />,
        tabBarActiveTintColor: p.primary,
        tabBarInactiveTintColor: p.muted,
        tabBarLabelStyle: { fontSize: 14, fontWeight: "600" },
        // 没有图标库，标签只显示文字
        tabBarIcon: () => null,
        tabBarIconStyle: { display: "none" },
        tabBarLabelPosition: "beside-icon",
      }}
    >
      <Tabs.Screen name="index" options={{ title: "今日" }} />
      <Tabs.Screen name="inbox" options={{ title: "投喂" }} />
      <Tabs.Screen name="kb" options={{ title: "知识库" }} />
      <Tabs.Screen name="chat" options={{ title: "对话" }} />
      <Tabs.Screen name="journal" options={{ title: "日记" }} />
    </Tabs>
  );
}
