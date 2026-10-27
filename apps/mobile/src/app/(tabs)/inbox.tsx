// 投喂：文字 / 链接 / 图片 → POST /api/kb/inbox；系统分享菜单进来时预填。下面是消化任务列表。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { useEffect, useState } from "react";
import { Image, Pressable, Switch, View } from "react-native";
import type { KbJob } from "@life/shared";
import { errorMessage } from "../../lib/api.ts";
import { keys, shortTime } from "../../lib/format.ts";
import { newClientId } from "../../lib/ids.ts";
import { sendOrQueue } from "../../lib/queue.ts";
import { draftFromShare, emptyDraft, validateDraft, type InboxDraft } from "../../lib/share.ts";
import { useApi, useSession } from "../../session.tsx";
import { Button, Card, Chip, Empty, ErrorText, Input, Notice, Screen, Section, T } from "../../ui/components.tsx";
import { usePalette } from "../../ui/theme.ts";

const STATUS: Record<KbJob["status"], { label: string; tone: "default" | "success" | "danger" | "warn" }> = {
  queued: { label: "排队中", tone: "warn" },
  running: { label: "消化中", tone: "warn" },
  done: { label: "完成", tone: "success" },
  failed: { label: "失败", tone: "danger" },
};

export default function InboxScreen() {
  const api = useApi();
  const { queue, queueItems } = useSession();
  const qc = useQueryClient();
  const p = usePalette();
  const share = useShareIntentContext();
  const [draft, setDraft] = useState<InboxDraft>(emptyDraft);
  const [digest, setDigest] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [fromShare, setFromShare] = useState(false);

  // 系统分享菜单进来：预填后清掉，避免下次再填一遍
  useEffect(() => {
    if (!share.hasShareIntent) return;
    setDraft(draftFromShare(share.shareIntent));
    setFromShare(true);
    setMsg(null);
    setFormError(null);
    share.resetShareIntent();
    // 只在有新分享时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [share.hasShareIntent]);

  const jobs = useQuery({
    queryKey: keys.kbJobs,
    queryFn: () => api.kbJobs({ limit: 30 }),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "queued" || j.status === "running") ? 3000 : false),
  });

  const submit = useMutation({
    mutationFn: () =>
      sendOrQueue(api, queue, {
        kind: "inbox",
        input: {
          title: draft.title.trim() || undefined,
          // 契约要求 text 或 url 至少一个；只有图片时给一句说明
          text: draft.text.trim() || (draft.file && !draft.url.trim() ? `（手机投喂的图片：${draft.file.name}）` : undefined),
          url: draft.url.trim() || undefined,
          digest,
          clientId: newClientId(),
          file: draft.file ? { uri: draft.file.uri, name: draft.file.name, type: draft.file.type } : undefined,
        },
      }),
    onSuccess: (r) => {
      setDraft(emptyDraft);
      setFromShare(false);
      setMsg(r === "queued" ? "离线，已存到本地，联网后补发" : digest ? "已投喂，服务器开始消化" : "已存为原稿");
      if (r === "sent") void qc.invalidateQueries({ queryKey: keys.kbJobs });
    },
  });

  function onSubmit() {
    const err = validateDraft(draft);
    setFormError(err);
    setMsg(null);
    if (!err) submit.mutate();
  }

  async function pickImage() {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.85, allowsMultipleSelection: false });
    const a = r.canceled ? undefined : r.assets[0];
    if (!a) return;
    const type = a.mimeType ?? (a.uri.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg");
    setDraft((d) => ({ ...d, file: { uri: a.uri, name: a.fileName ?? `image.${type.split("/")[1]}`, type, size: a.fileSize ?? null } }));
  }

  const pendingInbox = queueItems.filter((i) => i.kind === "inbox");
  const set = (k: keyof Omit<InboxDraft, "file">) => (v: string) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <Screen refreshing={jobs.isRefetching} onRefresh={() => void jobs.refetch()}>
      {fromShare && <Notice tone="success">已填入分享的内容，确认后投喂</Notice>}
      <Section title="投喂到知识库">
        <Card>
          <Input label="标题（可选）" placeholder="标题（可选）" value={draft.title} onChangeText={set("title")} />
          <Input label="链接" placeholder="https://…" autoCapitalize="none" keyboardType="url" value={draft.url} onChangeText={set("url")} />
          <Input label="文字" placeholder="粘贴文字或写下想法" multiline value={draft.text} onChangeText={set("text")} />
          {draft.file ? (
            <View style={{ gap: 8 }}>
              <Image source={{ uri: draft.file.uri }} accessibilityLabel="已选图片" style={{ width: "100%", height: 180, borderRadius: 8 }} resizeMode="cover" />
              <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                <View style={{ flex: 1 }}>
                  <T muted size={13} numberOfLines={1}>
                    {draft.file.name}
                  </T>
                </View>
                <Button small variant="secondary" title="移除图片" onPress={() => setDraft((d) => ({ ...d, file: null }))} />
              </View>
            </View>
          ) : (
            <Button variant="secondary" title="选一张图片" onPress={() => void pickImage()} />
          )}
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
            <T>立即消化</T>
            <Switch
              accessibilityLabel="立即消化"
              value={digest}
              onValueChange={setDigest}
              trackColor={{ true: p.primary, false: p.border }}
            />
          </View>
          <T muted size={13}>
            {digest ? "服务器 agent 会整理成 wiki 页（by: server-agent，未审阅）" : "只保存原稿到 raw/inbox，不消化"}
          </T>
          <ErrorText error={formError ?? submit.error} />
          {msg && <T size={14} color={msg.startsWith("离线") ? p.warn : p.success}>{msg}</T>}
          <Button title="投喂" onPress={onSubmit} loading={submit.isPending} />
        </Card>
      </Section>

      <Section title="消化任务">
        {pendingInbox.map((i) => (
          <Card key={i.clientId}>
            <T>{i.label}</T>
            <Chip label="待发送" tone="warn" />
          </Card>
        ))}
        {jobs.isError ? (
          <ErrorText error={jobs.error} />
        ) : !jobs.data ? (
          <Empty>加载中…</Empty>
        ) : jobs.data.length === 0 && pendingInbox.length === 0 ? (
          <Empty>还没有投喂过</Empty>
        ) : (
          jobs.data.map((j) => <JobRow key={j.id} job={j} />)
        )}
      </Section>
    </Screen>
  );
}

function JobRow({ job }: { job: KbJob }) {
  const api = useApi();
  const qc = useQueryClient();
  const router = useRouter();
  const p = usePalette();
  const s = STATUS[job.status];
  const retry = useMutation({
    mutationFn: () => api.kbRetryJob(job.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.kbJobs }),
  });
  const open = (path: string) => router.push({ pathname: "/kb/file", params: { path } });
  const mdPaths = job.changedPaths.filter((x) => x.toLowerCase().endsWith(".md"));
  return (
    <Card>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <T bold numberOfLines={2}>
            {job.title || job.rawPath}
          </T>
        </View>
        <Chip label={s.label} tone={s.tone} />
      </View>
      <T muted size={13}>
        {shortTime(job.createdAt)} · 来自 {job.machineName}
      </T>
      {job.error ? <ErrorText error={job.error} /> : null}
      {mdPaths.length > 0 && (
        <View style={{ gap: 2 }}>
          <T muted size={13}>改动：</T>
          {mdPaths.map((x) => (
            <Pressable key={x} accessibilityRole="link" accessibilityLabel={`打开 ${x}`} onPress={() => open(x)} style={{ minHeight: 32, justifyContent: "center" }}>
              <T size={14} color={p.primary}>
                {x}
              </T>
            </Pressable>
          ))}
        </View>
      )}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {job.rawPath.endsWith(".md") && <Button small variant="secondary" title="看原稿" onPress={() => open(job.rawPath)} />}
        {job.status === "failed" && <Button small title="重试" loading={retry.isPending} onPress={() => retry.mutate()} />}
      </View>
      {retry.error ? <T size={13} color={p.danger}>{errorMessage(retry.error)}</T> : null}
    </Card>
  );
}
