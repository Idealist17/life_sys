// 对话列表
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Pressable, View } from "react-native";
import { keys, shortTime } from "../../lib/format.ts";
import { useApi } from "../../session.tsx";
import { Button, Card, Chip, Empty, ErrorText, Loading, Screen, T } from "../../ui/components.tsx";

export default function ChatListScreen() {
  const api = useApi();
  const router = useRouter();
  const list = useQuery({ queryKey: keys.conversations, queryFn: () => api.conversations(50) });

  return (
    <Screen refreshing={list.isRefetching} onRefresh={() => void list.refetch()}>
      <Button title="新对话" onPress={() => router.push({ pathname: "/chat/[id]", params: { id: "new" } })} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText error={list.error} />
      ) : list.data.length === 0 ? (
        <Empty>还没有对话。人生 agent 读得到你的目标、原则和知识库，结构性改动会先问你。</Empty>
      ) : (
        list.data.map((c) => (
          <Pressable
            key={c.id}
            accessibilityRole="button"
            accessibilityLabel={`对话：${c.title}`}
            onPress={() => router.push({ pathname: "/chat/[id]", params: { id: c.id } })}
          >
            <Card>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <T bold numberOfLines={2}>
                    {c.title || "（无标题）"}
                  </T>
                </View>
                {c.status === "ended" ? <Chip label="已结束" /> : <Chip label="进行中" tone="success" />}
              </View>
              <T muted size={13}>
                {shortTime(c.updatedAt)} · 来自 {c.machineName}
              </T>
            </Card>
          </Pressable>
        ))
      )}
    </Screen>
  );
}
