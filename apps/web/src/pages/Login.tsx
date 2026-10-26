import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { loginInput } from "@life/shared";
import { api } from "../api.ts";
import { Button, ErrorText, Field, inputCls } from "../components/ui.tsx";

export function LoginPage() {
  const [password, setPassword] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;

  const login = useMutation({
    mutationFn: api.login,
    onSuccess: async () => {
      qc.clear();
      await qc.fetchQuery({ queryKey: ["me"], queryFn: api.me });
      navigate(from && from !== "/login" ? from : "/", { replace: true });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = loginInput.safeParse({ password });
    if (!parsed.success) {
      setFormError("请输入密码");
      return;
    }
    setFormError(null);
    login.mutate(parsed.data.password);
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-900"
      >
        <h1 className="mb-1 text-2xl font-bold">人生系统</h1>
        <p className="mb-6 text-sm text-slate-600 dark:text-slate-400">输入密码登录</p>
        <Field label="密码">
          <input
            type="password"
            className={inputCls}
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ErrorText error={formError ?? login.error} />
        <Button type="submit" variant="primary" className="mt-4 w-full" disabled={login.isPending}>
          {login.isPending ? "登录中…" : "登录"}
        </Button>
      </form>
    </main>
  );
}
