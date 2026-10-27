// 知识库：目录树（wiki → raw → 其他）+ 全文搜索
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { KbEntry } from "@life/shared";
import { keys, shortTime } from "../../lib/format.ts";
import { buildTree, splitSnippet, type TreeSection } from "../../lib/kb.ts";
import { useApi } from "../../session.tsx";
import { Button, Card, Empty, ErrorText, Input, Loading, Screen, Section, T } from "../../ui/components.tsx";
import { usePalette } from "../../ui/theme.ts";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function KbScreen() {
  const api = useApi();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const query = useDebounced(q.trim(), 300);
  const tree = useQuery({ queryKey: keys.kbTree, queryFn: api.kbTree });
  const sync = useMutation({
    mutationFn: api.kbSync,
    onSuccess: (t) => qc.setQueryData(keys.kbTree, t),
  });
  const sections = useMemo(() => (tree.data ? buildTree(tree.data.entries) : []), [tree.data]);

  return (
    <Screen refreshing={tree.isRefetching} onRefresh={() => void tree.refetch()}>
      <Input label="搜索知识库" placeholder="搜索知识库" value={q} onChangeText={setQ} returnKeyType="search" autoCorrect={false} />
      {query ? (
        <SearchResults q={query} />
      ) : tree.isPending ? (
        <Loading />
      ) : tree.isError ? (
        <ErrorText error={tree.error} />
      ) : (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <T muted size={13}>
                {tree.data.head ? `版本 ${tree.data.head.slice(0, 7)}` : "服务器还没有克隆知识库"}
                {tree.data.lastSyncAt ? ` · 同步于 ${shortTime(tree.data.lastSyncAt)}` : ""}
              </T>
            </View>
            <Button small variant="secondary" title="同步" loading={sync.isPending} onPress={() => sync.mutate()} />
          </View>
          {tree.data.syncError ? <ErrorText error={`同步失败：${tree.data.syncError}`} /> : null}
          <ErrorText error={sync.error} />
          {sections.length === 0 ? <Empty>知识库是空的</Empty> : sections.map((s) => <TreeView key={s.area} section={s} />)}
        </>
      )}
    </Screen>
  );
}

function TreeView({ section }: { section: TreeSection }) {
  // wiki 默认展开，raw 和其他默认收起
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const p = usePalette();
  const router = useRouter();
  const defaultOpen = section.area === "wiki";
  return (
    <Section title={section.title}>
      {section.groups.map((g) => {
        const isOpen = open[g.dir] ?? defaultOpen;
        const count = g.entries.length;
        return (
          <Card key={g.dir} style={{ gap: 0, paddingVertical: 4 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: isOpen }}
              accessibilityLabel={`${g.dir || "根目录"}，${count} 个文件`}
              onPress={() => setOpen((o) => ({ ...o, [g.dir]: !isOpen }))}
              style={{ minHeight: 44, justifyContent: "center" }}
            >
              <Text style={{ color: p.text, fontSize: 15, fontWeight: "600" }}>
                {isOpen ? "▾" : "▸"} {g.dir || "（根目录）"} <Text style={{ color: p.muted, fontWeight: "400" }}>{count}</Text>
              </Text>
            </Pressable>
            {isOpen &&
              g.entries.map((e) => (
                <EntryRow key={e.path} entry={e} onPress={() => router.push({ pathname: "/kb/file", params: { path: e.path } })} />
              ))}
          </Card>
        );
      })}
    </Section>
  );
}

function EntryRow({ entry, onPress }: { entry: KbEntry; onPress: () => void }) {
  const p = usePalette();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={entry.title}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingLeft: 16, opacity: pressed ? 0.6 : 1 })}
    >
      <Text style={{ color: p.primary, fontSize: 15 }} numberOfLines={1}>
        {entry.title}
      </Text>
      {entry.type ? <Text style={{ color: p.muted, fontSize: 12 }}>{entry.type}</Text> : null}
    </Pressable>
  );
}

function SearchResults({ q }: { q: string }) {
  const api = useApi();
  const p = usePalette();
  const router = useRouter();
  const res = useQuery({ queryKey: keys.kbSearch(q), queryFn: () => api.kbSearch(q) });
  if (res.isPending) return <Loading />;
  if (res.isError) return <ErrorText error={res.error} />;
  if (res.data.length === 0) return <Empty>没有找到「{q}」</Empty>;
  return (
    <Section title={`搜索结果（${res.data.length}）`}>
      {res.data.map((h) => (
        <Pressable
          key={h.entry.path}
          accessibilityRole="link"
          accessibilityLabel={h.entry.title}
          onPress={() => router.push({ pathname: "/kb/file", params: { path: h.entry.path } })}
        >
          <Card>
            <T bold color={p.primary}>
              {h.entry.title}
            </T>
            <T muted size={12}>
              {h.entry.path}
            </T>
            <Text style={{ color: p.text, fontSize: 14, lineHeight: 21 }}>
              {splitSnippet(h.snippet).map((part, i) =>
                part.hit ? (
                  <Text key={i} style={{ backgroundColor: p.highlight, fontWeight: "700" }}>
                    {part.text}
                  </Text>
                ) : (
                  <Text key={i}>{part.text}</Text>
                ),
              )}
            </Text>
          </Card>
        </Pressable>
      ))}
    </Section>
  );
}
