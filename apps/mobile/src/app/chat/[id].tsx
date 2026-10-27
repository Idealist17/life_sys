// 单个对话：流式回复、工具调用卡片、同意 / 拒绝、结束对话
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetch as expoFetch } from "expo/fetch";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatConfirmInput, ChatMessage, ChatSendInput } from "@life/shared";
import { errorMessage } from "../../lib/api.ts";
import { chatReducer, initialChatState, pendingCalls, stateFromDetail } from "../../lib/chatState.ts";
import { keys } from "../../lib/format.ts";
import { newClientId } from "../../lib/ids.ts";
import { streamChat, type StreamFetch } from "../../lib/sse.ts";
import { useApi } from "../../session.tsx";
import { Button, ErrorText, Input, Loading, Notice } from "../../ui/components.tsx";
import { ToolCallCard } from "../../ui/ToolCallCard.tsx";
import { usePalette } from "../../ui/theme.ts";

// expo/fetch 的返回值满足 StreamFetch 要的那几个字段
const streamFetch = expoFetch as unknown as StreamFetch;

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === "new";
  const api = useApi();
  const qc = useQueryClient();
  const router = useRouter();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const [text, setText] = useState("");
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<FlatList<ChatMessage>>(null);

  const detail = useQuery({
    queryKey: keys.conversation(id ?? ""),
    queryFn: () => api.conversation(id!),
    enabled: !!id && !isNew,
    // 流结束后才刷新，避免覆盖正在接收的内容
    staleTime: Infinity,
  });
  useEffect(() => {
    if (detail.data) {
      const { messages, ...conv } = detail.data;
      dispatch({ type: "reset", state: stateFromDetail(conv, messages) });
    }
  }, [detail.data]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(
    async (path: "/chat" | "/chat/confirm", input: ChatSendInput | ChatConfirmInput) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        await streamChat(api.config, path, input, {
          fetch: streamFetch,
          signal: ctrl.signal,
          onEvent: (event) => dispatch({ type: "event", event }),
        });
      } catch (e) {
        if (!ctrl.signal.aborted) dispatch({ type: "stream_failed", error: errorMessage(e) });
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        void qc.invalidateQueries({ queryKey: keys.conversations });
      }
    },
    [api.config, qc],
  );

  const conversationId = state.conversation?.id ?? (isNew ? undefined : id);
  const ended = state.conversation?.status === "ended";
  const waiting = pendingCalls(state);

  function send() {
    const msg = text.trim();
    if (!msg || state.streaming) return;
    const clientId = newClientId();
    setText("");
    dispatch({ type: "send", text: msg, clientId });
    void run("/chat", { conversationId, message: msg, clientId });
  }

  function confirm(list: { callId: string; approve: boolean }[]) {
    if (!state.pending || !conversationId) return;
    const messageId = state.pending.messageId;
    dispatch({ type: "confirm", decisions: list });
    setDecisions({});
    void run("/chat/confirm", { conversationId, messageId, decisions: list });
  }

  /** 单个调用直接提交；多个调用都选完了一起提交 */
  function decide(callId: string, approve: boolean) {
    const next = { ...decisions, [callId]: approve };
    const ids = state.pending?.callIds ?? [];
    if (ids.every((c) => c in next)) confirm(ids.map((c) => ({ callId: c, approve: next[c]! })));
    else setDecisions(next);
  }

  const end = useMutation({
    mutationFn: () => api.endConversation(conversationId!),
    onSuccess: (c) => {
      dispatch({ type: "event", event: { type: "conversation", conversation: c } });
      void qc.invalidateQueries({ queryKey: keys.conversations });
    },
  });

  function askEnd() {
    Alert.alert("结束对话", "结束后服务器会把要点写成 agent 笔记，电脑端 agent 能接上。", [
      { text: "取消", style: "cancel" },
      { text: "结束", style: "destructive", onPress: () => end.mutate() },
    ]);
  }

  if (!isNew && detail.isPending) return <Loading />;
  if (!isNew && detail.isError) {
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: p.bg }}>
        <ErrorText error={detail.error} />
        <Button variant="secondary" title="返回" onPress={() => router.back()} />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: p.bg }}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={Platform.OS === "ios" ? 64 : 0}
    >
      <Stack.Screen
        options={{
          title: state.conversation?.title || "新对话",
          headerRight: () =>
            conversationId && !ended ? (
              <Button small variant="secondary" title="结束对话" loading={end.isPending} disabled={state.streaming} onPress={askEnd} />
            ) : null,
        }}
      />
      <FlatList
        ref={listRef}
        data={state.messages}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ padding: 16, gap: 12 }}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <MessageView
            message={item}
            pendingIds={state.pending?.messageId === item.id ? state.pending.callIds : []}
            decisions={decisions}
            onDecide={decide}
            busy={state.streaming}
          />
        )}
        ListEmptyComponent={
          <Text style={{ color: p.muted, fontSize: 14 }}>
            想聊什么？比如「看看我这周的进度」「帮我把这篇文章和目标关联起来」。结构性改动（新增目标、改权重、改状态）会先请你确认。
          </Text>
        }
        ListFooterComponent={
          <View style={{ gap: 8 }}>
            {state.streaming && <ActivityIndicator color={p.primary} accessibilityLabel="正在生成" />}
            {waiting.length > 1 && !state.streaming && <Notice>有 {waiting.length} 个操作等你确认，全部选完后一起提交</Notice>}
            {state.error && <ErrorText error={state.error} />}
            {end.error ? <ErrorText error={end.error} /> : null}
            {ended && <Notice tone="success">对话已结束{state.conversation?.noteId ? "，已写入 agent 笔记" : ""}</Notice>}
          </View>
        }
      />
      {!ended && (
        <View
          style={{
            flexDirection: "row",
            gap: 8,
            padding: 12,
            paddingBottom: 12 + insets.bottom,
            borderTopWidth: 1,
            borderColor: p.border,
            backgroundColor: p.card,
            alignItems: "flex-end",
          }}
        >
          <View style={{ flex: 1 }}>
            <Input
              label="消息"
              placeholder={waiting.length ? "先处理上面的确认" : "说点什么"}
              multiline
              value={text}
              onChangeText={setText}
              editable={!waiting.length}
              style={{ minHeight: 44, maxHeight: 140 }}
            />
          </View>
          <Button title="发送" onPress={send} disabled={!text.trim() || state.streaming || waiting.length > 0} />
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

function MessageView({
  message,
  pendingIds,
  decisions,
  onDecide,
  busy,
}: {
  message: ChatMessage;
  pendingIds: string[];
  decisions: Record<string, boolean>;
  onDecide: (callId: string, approve: boolean) => void;
  busy: boolean;
}) {
  const p = usePalette();
  const mine = message.role === "user";
  return (
    <View style={{ alignItems: mine ? "flex-end" : "stretch", gap: 6 }}>
      {message.blocks.map((b, i) =>
        b.type === "text" ? (
          b.text ? (
            <View
              key={i}
              style={{
                maxWidth: mine ? "85%" : "100%",
                backgroundColor: mine ? p.primary : p.card,
                borderColor: p.border,
                borderWidth: mine ? 0 : 1,
                borderRadius: 12,
                paddingHorizontal: 12,
                paddingVertical: 8,
              }}
            >
              <Text selectable style={{ color: mine ? p.onPrimary : p.text, fontSize: 16, lineHeight: 23 }}>
                {b.text}
              </Text>
            </View>
          ) : null
        ) : (
          <ToolCallCard
            key={b.id}
            call={b}
            decision={decisions[b.id]}
            disabled={busy}
            onDecide={pendingIds.includes(b.id) ? (approve) => onDecide(b.id, approve) : undefined}
          />
        ),
      )}
      {!mine && message.provider ? <Text style={{ color: p.muted, fontSize: 12 }}>{message.provider}</Text> : null}
    </View>
  );
}
