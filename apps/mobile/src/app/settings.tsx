// 设置 / 首次启动：服务器地址、机器 token、测试连接；离线队列
import { Stack, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Me } from "@life/shared";
import { createApi, errorMessage, normalizeBaseUrl } from "../lib/api.ts";
import { shortTime } from "../lib/format.ts";
import { DEFAULT_SERVER_URL, useSession } from "../session.tsx";
import { Button, Card, Chip, Empty, ErrorText, Field, Input, Notice, Screen, Section, T } from "../ui/components.tsx";
import { usePalette } from "../ui/theme.ts";

export default function SettingsScreen() {
  const s = useSession();
  const router = useRouter();
  const p = usePalette();
  const [url, setUrl] = useState(s.config?.baseUrl ?? DEFAULT_SERVER_URL);
  // token 不回显，留空表示沿用已保存的
  const [token, setToken] = useState("");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flushMsg, setFlushMsg] = useState<string | null>(null);

  useEffect(() => {
    if (s.config) setUrl(s.config.baseUrl);
  }, [s.config]);

  function inputs() {
    const baseUrl = normalizeBaseUrl(url);
    const t = token.trim() || s.config?.token || "";
    if (!baseUrl) return { error: "服务器地址要以 https:// 开头" } as const;
    if (!t) return { error: "填入机器 token" } as const;
    return { cfg: { baseUrl, token: t } } as const;
  }

  async function test(saveAfter: boolean) {
    const r = inputs();
    setResult(null);
    if ("error" in r) return setError(r.error ?? null);
    setError(null);
    setTesting(true);
    try {
      const me = await createApi(r.cfg).me();
      setResult(me);
      if (saveAfter) {
        await s.save(r.cfg, me);
        setToken("");
        if (router.canGoBack()) router.back();
        else router.replace("/");
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTesting(false);
    }
  }

  async function flushNow() {
    setFlushMsg(null);
    const r = await s.flush();
    if (!r) return;
    setFlushMsg(r.unauthorized ? "token 失效，补发暂停" : `发出 ${r.sent} 条，剩 ${r.remaining} 条`);
  }

  const firstRun = !s.config;

  return (
    <Screen>
      <Stack.Screen options={{ title: firstRun ? "连接服务器" : "设置", headerBackVisible: !firstRun }} />
      {s.unauthorized && <Notice>服务器拒绝了当前 token（可能已被吊销），请重新填写。</Notice>}

      <Section title="服务器">
        <Card>
          <Field label="服务器地址">
            <Input label="服务器地址" value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          </Field>
          <Field
            label="机器 token"
            hint={s.config ? "已保存。留空表示不改。" : "在网页「设置 → 机器」里新建一台叫 android 的机器，复制它的 token 粘贴到这里。token 只显示一次。"}
          >
            <Input
              label="机器 token"
              value={token}
              onChangeText={setToken}
              placeholder={s.config ? "••••••（已保存）" : "粘贴 token"}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
            />
          </Field>
          <ErrorText error={error} />
          {result && (
            <T color={p.success}>
              连接成功：本机是「{result.machine.name}」，服务器今天是 {result.today}（{result.timeZone}）
            </T>
          )}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Button variant="secondary" title="测试连接" loading={testing} onPress={() => void test(false)} />
            </View>
            <View style={{ flex: 1 }}>
              <Button title="保存" disabled={testing} onPress={() => void test(true)} />
            </View>
          </View>
        </Card>
        {s.me && s.config && (
          <T muted size={13}>
            当前：{s.me.machine.name} @ {s.config.baseUrl}
          </T>
        )}
      </Section>

      {!firstRun && (
        <Section
          title={`待发送（${s.queueItems.length}）`}
          right={s.queueItems.length ? <Button small variant="secondary" title="立即补发" onPress={() => void flushNow()} /> : undefined}
        >
          {flushMsg && <T muted size={13}>{flushMsg}</T>}
          {s.queueItems.length === 0 ? (
            <Empty>离线时的记录、日记、投喂会存在这里，联网或回到应用时自动补发。</Empty>
          ) : (
            s.queueItems.map((i) => (
              <Card key={i.clientId}>
                <T>{i.label}</T>
                <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  {i.dead ? <Chip label="服务器拒收" tone="danger" /> : <Chip label="等待补发" tone="warn" />}
                  <T muted size={12}>
                    {shortTime(i.createdAt)}
                    {i.attempts ? ` · 试过 ${i.attempts} 次` : ""}
                  </T>
                </View>
                {i.lastError ? <ErrorText error={i.lastError} /> : null}
                <Button small variant="danger" title="删除" onPress={() => void s.queue.remove(i.clientId)} />
              </Card>
            ))
          )}
        </Section>
      )}

      {!firstRun && (
        <Section title="退出">
          <Button variant="danger" title="清除 token" onPress={() => void s.signOut()} />
          <T muted size={13}>清除后需要重新填写 token。离线队列保留。</T>
        </Section>
      )}
    </Screen>
  );
}
