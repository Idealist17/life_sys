import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { ApiError, setUnauthorizedHandler } from "./api.ts";
import { Layout } from "./components/Layout.tsx";
import { LoginPage } from "./pages/Login.tsx";
import { TodayPage } from "./pages/Today.tsx";
import { GoalsPage } from "./pages/Goals.tsx";
import { GoalDetailPage } from "./pages/GoalDetail.tsx";
import { JournalPage } from "./pages/Journal.tsx";
import { DecisionsPage } from "./pages/Decisions.tsx";
import { DecisionDetailPage } from "./pages/DecisionDetail.tsx";
import { NotesPage } from "./pages/Notes.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { KbPage } from "./pages/Kb.tsx";
import { InboxPage } from "./pages/Inbox.tsx";
import { ChatPage } from "./pages/Chat.tsx";

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        // 4xx 不重试（特别是 401）
        retry: (count, err) => !(err instanceof ApiError && err.status > 0 && err.status < 500) && count < 2,
      },
    },
  });
}

export function App() {
  const [client] = useState(makeClient);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      client.clear();
      if (window.location.pathname !== "/login") {
        navigate("/login", { replace: true, state: { from: window.location.pathname } });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [client, navigate]);

  // 切换页面时把焦点移到主内容，方便读屏用户。
  // 页面自己改 URL（例如新对话拿到 id）时带 state.keepFocus，不抢输入框的焦点
  const keepFocus = (location.state as { keepFocus?: boolean } | null)?.keepFocus === true;
  useEffect(() => {
    if (keepFocus) return;
    document.getElementById("main")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [location.pathname]);

  return (
    <QueryClientProvider client={client}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<Layout />}>
          <Route index element={<TodayPage />} />
          <Route path="goals" element={<GoalsPage />} />
          <Route path="goals/:id" element={<GoalDetailPage />} />
          <Route path="journal" element={<JournalPage />} />
          <Route path="decisions" element={<DecisionsPage />} />
          <Route path="decisions/:id" element={<DecisionDetailPage />} />
          <Route path="notes" element={<NotesPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="kb/*" element={<KbPage />} />
          <Route path="inbox" element={<InboxPage />} />
          {/* 一条可选参数的路由：/chat → /chat/:id 时组件不重新挂载，正在读的流不断 */}
          <Route path="chat/:id?" element={<ChatPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </QueryClientProvider>
  );
}
