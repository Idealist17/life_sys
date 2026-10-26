import { describe, expect, test } from "bun:test";
import { PASSWORD, provider, setup } from "./helpers.ts";

describe("鉴权", () => {
  test("未登录访问 401，health 公开", async () => {
    const t = setup();
    expect((await t.req("GET", "/api/health")).status).toBe(200);
    for (const path of ["/api/me", "/api/goals", "/api/overview", "/api/export"]) {
      const r = await t.req("GET", path);
      expect(r.status).toBe(401);
      expect(typeof r.json.error).toBe("string");
    }
    expect((await t.req("POST", "/api/logs", { content: "x" })).status).toBe(401);
    expect((await t.req("GET", "/api/me", undefined, { cookie: "life_session=forged" })).status).toBe(401);
  });

  test("错误密码 401；同一 IP 失败 5 次后 429，别的 IP 不受影响", async () => {
    const t = setup();
    const login = (password: string, ip: string) =>
      t.req("POST", "/api/auth/login", { password }, { "x-forwarded-for": ip });
    for (let i = 0; i < 5; i++) expect((await login("wrong", "1.1.1.1")).status).toBe(401);
    expect((await login(PASSWORD, "1.1.1.1")).status).toBe(429);
    expect((await login(PASSWORD, "2.2.2.2")).status).toBe(200);
  });

  test("登录后 cookie 可用，登出后失效；cookie 属性正确", async () => {
    const t = setup();
    const res = await t.app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toContain("Secure");
    await t.login();
    const me = await t.web("GET", "/api/me");
    expect(me.status).toBe(200);
    expect(me.json.machine.name).toBe("web");
    expect(me.json.timeZone).toBe("Asia/Shanghai");
    expect(me.json.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await t.web("POST", "/api/auth/logout")).status).toBe(200);
    expect((await t.web("GET", "/api/me")).status).toBe(401);
  });

  test("token 绑定机器：记录显示该机器名，source=agent；吊销后 401", async () => {
    const t = setup();
    await t.login();
    const created = await t.web("POST", "/api/machines", { name: "laptop" });
    expect(created.status).toBe(201);
    const token: string = created.json.token;
    expect(token.length).toBeGreaterThanOrEqual(43);
    const laptop = t.agent(token);

    const me = await laptop("GET", "/api/me");
    expect(me.json.machine.name).toBe("laptop");
    expect(me.json.machine.kind).toBe("computer");

    const log = await laptop("POST", "/api/logs", {
      content: "写了点代码",
      refs: [{ path: "src/a.ts" }, { machine: "desktop", path: "b.md" }],
    });
    expect(log.status).toBe(201);
    expect(log.json.machineName).toBe("laptop");
    expect(log.json.source).toBe("agent");
    expect(log.json.refs).toEqual([
      { machine: "laptop", path: "src/a.ts" },
      { machine: "desktop", path: "b.md" },
    ]);

    const webLog = await t.web("POST", "/api/logs", { content: "网页录入" });
    expect(webLog.json.machineName).toBe("web");
    expect(webLog.json.source).toBe("user");

    const machines = (await t.web("GET", "/api/machines")).json;
    expect(machines.find((m: any) => m.name === "laptop").lastSeenAt).not.toBeNull();
    expect(JSON.stringify(machines)).not.toContain("tokenHash");

    // 名字重复
    expect((await t.web("POST", "/api/machines", { name: "laptop" })).status).toBe(409);
    // agent 不能管理机器
    expect((await laptop("POST", "/api/machines", { name: "evil" })).status).toBe(403);
    // 不能删 web
    const webId = machines.find((m: any) => m.name === "web").id;
    expect((await t.web("DELETE", `/api/machines/${webId}`)).status).toBe(400);

    const laptopId = me.json.machine.id;
    expect((await t.web("DELETE", `/api/machines/${laptopId}`)).status).toBe(200);
    expect((await laptop("GET", "/api/me")).status).toBe(401);
    expect((await t.web("GET", "/api/machines")).json.map((m: any) => m.name)).toEqual(["web"]);
    // 历史记录仍显示来源机器名
    const logs = (await t.web("GET", "/api/logs")).json;
    expect(logs.find((l: any) => l.id === log.json.id).machineName).toBe("laptop");

    // 同名重建：新 token 可用，旧 token 仍无效
    const again = await t.web("POST", "/api/machines", { name: "laptop" });
    expect(again.status).toBe(201);
    expect(again.json.machine.id).toBe(laptopId);
    expect((await t.agent(again.json.token)("GET", "/api/me")).status).toBe(200);
    expect((await laptop("GET", "/api/me")).status).toBe(401);
    expect((await t.req("GET", "/api/me", undefined, { authorization: "Bearer nope" })).status).toBe(401);
  });

  test("未知 /api 路径 404 JSON；校验失败 400 带 details；providers 不返回 apiKey", async () => {
    const t = setup({ providers: [provider("a"), provider("b")] });
    await t.login();
    const nf = await t.web("GET", "/api/nope");
    expect(nf.status).toBe(404);
    expect(nf.json.error).toBeTruthy();
    const bad = await t.web("POST", "/api/goals", { title: "" });
    expect(bad.status).toBe(400);
    expect(Array.isArray(bad.json.details)).toBe(true);
    const p = await t.web("GET", "/api/providers");
    expect(p.json.map((x: any) => [x.name, x.isAnalyzer])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(JSON.stringify(p.json)).not.toContain("key-");
  });

  test("agent 不能改隐私设置", async () => {
    const t = setup();
    await t.login();
    const token = t.newMachine("pc");
    expect((await t.agent(token)("PATCH", "/api/settings", { journalToLlm: true })).status).toBe(403);
    expect((await t.agent(token)("GET", "/api/settings")).json).toEqual({ journalToLlm: false });
    expect((await t.web("PATCH", "/api/settings", { journalToLlm: true })).json).toEqual({ journalToLlm: true });
  });
});

describe("反向代理地址判断", () => {
  test("回环、内网、Docker 网桥视为代理，公网地址不是", async () => {
    const { isProxyAddress } = await import("../src/auth.ts");
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "172.17.0.1", "172.31.255.1", "10.0.0.2", "192.168.1.1", "fd00::1"]) {
      expect(isProxyAddress(ip)).toBe(true);
    }
    for (const ip of ["8.8.8.8", "172.32.0.1", "192.144.137.225", "2001:db8::1"]) {
      expect(isProxyAddress(ip)).toBe(false);
    }
  });
});
