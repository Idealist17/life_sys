// 登录后的外壳：移动端底部标签栏，桌面端侧边栏。同时负责鉴权检查。
import { Navigate, NavLink, Outlet, useLocation } from "react-router";
import { ApiError } from "../api.ts";
import { useMe } from "../lib/queries.ts";
import { ErrorText, Loading } from "./ui.tsx";

const NAV = [
  { to: "/", label: "今日", icon: "☀", end: true },
  { to: "/goals", label: "目标", icon: "◎", end: false },
  { to: "/journal", label: "日记", icon: "✎", end: false },
  { to: "/decisions", label: "决策", icon: "⚖", end: false },
  { to: "/notes", label: "动态", icon: "⇄", end: false },
  { to: "/settings", label: "设置", icon: "⚙", end: false },
];

export function Layout() {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) return <Loading />;
  if (me.isError) {
    if (me.error instanceof ApiError && me.error.status === 401) {
      return <Navigate to="/login" replace state={{ from: location.pathname }} />;
    }
    return (
      <div className="mx-auto max-w-md p-6">
        <ErrorText error={me.error} />
      </div>
    );
  }

  return (
    <div className="min-h-dvh md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-indigo-700"
      >
        跳到主要内容
      </a>

      {/* 桌面侧边栏 */}
      <nav
        aria-label="主导航"
        className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col gap-1 border-r border-slate-200 bg-white p-4 md:flex dark:border-slate-800 dark:bg-slate-900"
      >
        <p className="mb-4 px-2 text-lg font-bold text-indigo-700 dark:text-indigo-300">人生系统</p>
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2 font-medium ${
                isActive
                  ? "bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                  : "text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              }`
            }
          >
            <span aria-hidden="true" className="w-5 text-center">
              {n.icon}
            </span>
            {n.label}
          </NavLink>
        ))}
        <p className="mt-auto px-2 text-xs text-slate-600 dark:text-slate-400">
          今天 {me.data.today} · {me.data.machine.name}
        </p>
      </nav>

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl flex-1 px-4 pt-4 pb-28 outline-none md:px-8 md:pt-8 md:pb-8"
      >
        <Outlet />
      </main>

      {/* 移动端底部标签栏 */}
      <nav
        aria-label="主导航"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden dark:border-slate-800 dark:bg-slate-900/95"
      >
        <ul className="grid grid-cols-6">
          {NAV.map((n) => (
            <li key={n.to}>
              <NavLink
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  `flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium ${
                    isActive ? "text-indigo-700 dark:text-indigo-300" : "text-slate-600 dark:text-slate-400"
                  }`
                }
              >
                <span aria-hidden="true" className="text-lg leading-none">
                  {n.icon}
                </span>
                {n.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
