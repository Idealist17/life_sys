// 登录后的外壳：移动端底部标签栏，桌面端侧边栏。同时负责鉴权检查。
// 手机宽度放不下全部入口：底栏放常用的 5 个，其余收进「更多」。
import { useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation } from "react-router";
import { ApiError } from "../api.ts";
import { useMe } from "../lib/queries.ts";
import { ErrorText, Loading } from "./ui.tsx";

interface NavItem {
  to: string;
  label: string;
  icon: string;
  end: boolean;
  /** 手机底栏直接显示；否则在「更多」里 */
  primary: boolean;
}

const NAV: NavItem[] = [
  { to: "/", label: "今日", icon: "☀", end: true, primary: true },
  { to: "/goals", label: "目标", icon: "◎", end: false, primary: true },
  { to: "/journal", label: "日记", icon: "✎", end: false, primary: true },
  { to: "/decisions", label: "决策", icon: "⚖", end: false, primary: false },
  { to: "/chat", label: "对话", icon: "✉", end: false, primary: true },
  { to: "/kb", label: "知识库", icon: "▤", end: false, primary: true },
  { to: "/inbox", label: "投喂", icon: "⇣", end: false, primary: false },
  { to: "/notes", label: "动态", icon: "⇄", end: false, primary: false },
  { to: "/settings", label: "设置", icon: "⚙", end: false, primary: false },
];

const tabCls = (active: boolean) =>
  `flex min-h-14 w-full flex-col items-center justify-center gap-0.5 text-xs font-medium ${
    active ? "text-indigo-700 dark:text-indigo-300" : "text-slate-600 dark:text-slate-400"
  }`;

function MoreMenu({ items }: { items: NavItem[] }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const rootRef = useRef<HTMLLIElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const active = items.some((n) => location.pathname === n.to || location.pathname.startsWith(`${n.to}/`));

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <li ref={rootRef} className="relative">
      <button
        ref={btnRef}
        type="button"
        aria-expanded={open}
        aria-controls="nav-more"
        onClick={() => setOpen((o) => !o)}
        className={tabCls(active || open)}
      >
        <span aria-hidden="true" className="text-lg leading-none">
          ⋯
        </span>
        更多
      </button>
      {open && (
        <ul
          id="nav-more"
          className="absolute right-1 bottom-full mb-2 w-40 rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          {items.map((n) => (
            <li key={n.to}>
              <NavLink
                to={n.to}
                end={n.end}
                className={({ isActive }) =>
                  `flex min-h-11 items-center gap-3 rounded-lg px-3 font-medium ${
                    isActive
                      ? "bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
                      : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`
                }
              >
                <span aria-hidden="true" className="w-5 text-center">
                  {n.icon}
                </span>
                {n.label}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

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
          {NAV.filter((n) => n.primary).map((n) => (
            <li key={n.to}>
              <NavLink to={n.to} end={n.end} className={({ isActive }) => tabCls(isActive)}>
                <span aria-hidden="true" className="text-lg leading-none">
                  {n.icon}
                </span>
                {n.label}
              </NavLink>
            </li>
          ))}
          <MoreMenu items={NAV.filter((n) => !n.primary)} />
        </ul>
      </nav>
    </div>
  );
}
