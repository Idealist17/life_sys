// 知识库单个文件：frontmatter 标记、markdown 正文（双链 → 应用内跳转）、出链、反链
import { useQuery } from "@tanstack/react-query";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo } from "react";
import { Pressable, View } from "react-native";
import type { KbEntry } from "@life/shared";
import { keys, shortTime } from "../../lib/format.ts";
import { bodyToMarkdown } from "../../lib/kb.ts";
import { useApi } from "../../session.tsx";
import { Card, Chip, Empty, ErrorText, Loading, Screen, Section, T } from "../../ui/components.tsx";
import { AuthImage, KbMarkdown } from "../../ui/Markdown.tsx";
import { usePalette } from "../../ui/theme.ts";

const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;

export default function KbFileScreen() {
  const { path: raw } = useLocalSearchParams<{ path: string }>();
  const path = typeof raw === "string" ? raw : "";
  const api = useApi();
  const router = useRouter();
  const isImage = IMAGE_RE.test(path);
  const file = useQuery({ queryKey: keys.kbFile(path), queryFn: () => api.kbFile(path), enabled: !!path && !isImage });
  // 双链解析需要全部路径；目录树一般已经在缓存里
  const tree = useQuery({ queryKey: keys.kbTree, queryFn: api.kbTree });
  const allPaths = useMemo(() => tree.data?.entries.map((e) => e.path) ?? [], [tree.data]);
  const markdown = useMemo(
    () => (file.data ? bodyToMarkdown(file.data.body, allPaths, path) : ""),
    [file.data, allPaths, path],
  );
  const openPath = useCallback(
    (p: string) => router.push({ pathname: "/kb/file", params: { path: p } }),
    [router],
  );
  const title = file.data?.entry.title ?? path.split("/").pop()?.replace(/\.md$/i, "") ?? "知识库";

  if (isImage) {
    return (
      <Screen>
        <Stack.Screen options={{ title }} />
        <AuthImage uri={api.kbAssetUrl(path)} headers={api.authHeader} alt={path} />
        <T muted size={13}>{path}</T>
      </Screen>
    );
  }
  if (file.isPending) return <Loading />;
  if (file.isError) {
    return (
      <Screen>
        <Stack.Screen options={{ title }} />
        <ErrorText error={file.error} />
      </Screen>
    );
  }
  const f = file.data;
  const fm = f.frontmatter;
  const by = typeof fm.by === "string" ? fm.by : null;
  const reviewed = fm.reviewed;

  return (
    <Screen refreshing={file.isRefetching} onRefresh={() => void file.refetch()}>
      <Stack.Screen options={{ title }} />
      <View style={{ gap: 6 }}>
        <T size={22} bold selectable>
          {f.entry.title}
        </T>
        <T muted size={12} selectable>
          {f.entry.path} · {shortTime(f.entry.updatedAt)}
        </T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {f.entry.type ? <Chip label={f.entry.type} /> : null}
          {by ? <Chip label={`by ${by}`} /> : null}
          {reviewed === false ? <Chip label="未审阅" tone="warn" /> : null}
          {reviewed === true ? <Chip label="已审阅" tone="success" /> : null}
        </View>
      </View>

      {f.body.trim() ? (
        <KbMarkdown
          markdown={markdown}
          onKbLink={(p) => openPath(p)}
          assetUrl={api.kbAssetUrl}
          authHeader={api.authHeader}
        />
      ) : (
        <Empty>（空文件）</Empty>
      )}

      {f.outLinks.some((l) => !l.path) && (
        <T muted size={13}>
          找不到的链接：{f.outLinks.filter((l) => !l.path).map((l) => l.target).join("、")}
        </T>
      )}

      <Section title={`反链（${f.backlinks.length}）`}>
        {f.backlinks.length === 0 ? <Empty>没有其他页面链接到这里</Empty> : f.backlinks.map((b) => <LinkRow key={b.path} entry={b} onPress={() => openPath(b.path)} />)}
      </Section>
    </Screen>
  );
}

function LinkRow({ entry, onPress }: { entry: KbEntry; onPress: () => void }) {
  const p = usePalette();
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={entry.title} onPress={onPress}>
      <Card style={{ paddingVertical: 10 }}>
        <T color={p.primary}>{entry.title}</T>
        <T muted size={12}>
          {entry.path}
        </T>
      </Card>
    </Pressable>
  );
}
