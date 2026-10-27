import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { openDatabase } from "../src/db/index.ts";

const dist = mkdtempSync(join(tmpdir(), "life-dist-"));
afterAll(() => rmSync(dist, { recursive: true, force: true }));

test("托管前端产物，SPA 回落到 index.html，/api 未知路径仍是 JSON 404", async () => {
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>life</title>");
  writeFileSync(join(dist, "assets/app.js"), "console.log(1)");
  const { db } = openDatabase(":memory:");
  const { app } = createApp({
    db,
    config: { password: "x", timeZone: "Asia/Shanghai", dayStartHour: 0, cookieSecure: false, providers: [], analyzer: null, webDist: dist, vault: { dir: null, remote: null, syncIntervalSec: 0 }, agent: { chat: null, digest: null } },
  });

  const js = await app.request("/assets/app.js");
  expect(js.status).toBe(200);
  expect(await js.text()).toBe("console.log(1)");
  expect(js.headers.get("cache-control")).toContain("immutable");

  for (const path of ["/", "/goals/123", "/assets/missing.js", "/..%2f..%2fetc%2fpasswd"]) {
    const r = await app.request(path);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("<title>life</title>");
  }

  const api = await app.request("/api/zzz");
  expect(api.status).toBe(401);
  expect(((await api.json()) as { error: string }).error).toBeTruthy();
});
