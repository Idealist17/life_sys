// 日记：心情、精力 1–10 和正文 → POST /api/journal（离线先存本地）
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { keys, shortTime } from "../../lib/format.ts";
import { newClientId } from "../../lib/ids.ts";
import { sendOrQueue } from "../../lib/queue.ts";
import { todayFor, useApi, useSession } from "../../session.tsx";
import { Button, Card, Empty, ErrorText, Input, Notice, ScoreRow, Screen, Section, T } from "../../ui/components.tsx";
import { usePalette } from "../../ui/theme.ts";

export default function JournalScreen() {
  const api = useApi();
  const { queue, queueItems, me } = useSession();
  const qc = useQueryClient();
  const p = usePalette();
  const [mood, setMood] = useState<number | null>(null);
  const [energy, setEnergy] = useState<number | null>(null);
  const [content, setContent] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const recent = useQuery({ queryKey: [...keys.journal, "recent"], queryFn: () => api.journal({ limit: 14 }) });

  const save = useMutation({
    mutationFn: (m: number) =>
      sendOrQueue(api, queue, {
        kind: "journal",
        input: {
          mood: m,
          energy,
          content: content.trim() || undefined,
          // 离线补发时日期按写的那天算
          date: todayFor(me),
          clientId: newClientId(),
        },
      }),
    onSuccess: (r) => {
      setMood(null);
      setEnergy(null);
      setContent("");
      setMsg(r === "queued" ? "离线，已存到本地，联网后补发" : "已保存");
      if (r === "sent") {
        void qc.invalidateQueries({ queryKey: keys.journal });
        void qc.invalidateQueries({ queryKey: keys.overview });
      }
    },
  });

  function submit() {
    setMsg(null);
    if (!mood) return setFormError("先给心情打个分");
    setFormError(null);
    save.mutate(mood);
  }

  const pending = queueItems.filter((i) => i.kind === "journal");

  return (
    <Screen refreshing={recent.isRefetching} onRefresh={() => void recent.refetch()}>
      <Section title="写日记">
        <Card>
          <ScoreRow label="心情" value={mood} onChange={setMood} />
          <ScoreRow label="精力（可选）" value={energy} onChange={setEnergy} allowClear />
          <Input label="正文" placeholder="今天怎么样？" multiline value={content} onChangeText={setContent} style={{ minHeight: 140 }} />
          <T muted size={13}>日记只存在你的服务器上，默认不交给服务器端模型。</T>
          <ErrorText error={formError ?? save.error} />
          {msg && <T size={14} color={msg.startsWith("离线") ? p.warn : p.success}>{msg}</T>}
          <Button title="保存" onPress={submit} loading={save.isPending} />
        </Card>
      </Section>

      {pending.length > 0 && <Notice>{pending.length} 篇日记等联网后补发</Notice>}

      <Section title="最近">
        {recent.isError ? (
          <ErrorText error={recent.error} />
        ) : !recent.data ? (
          <Empty>加载中…</Empty>
        ) : recent.data.length === 0 ? (
          <Empty>还没有日记</Empty>
        ) : (
          recent.data.map((j) => (
            <Card key={j.id}>
              <T bold>
                {j.date} · 心情 {j.mood}
                {j.energy ? ` · 精力 ${j.energy}` : ""}
              </T>
              {j.content ? <T numberOfLines={4}>{j.content}</T> : null}
              <T muted size={12}>
                {shortTime(j.createdAt)} · 来自 {j.machineName}
              </T>
            </Card>
          ))
        )}
      </Section>
    </Screen>
  );
}
