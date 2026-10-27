// 知识库测试工具：临时目录、本地 bare 仓库当远端、带 kb 的应用。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../src/app.ts";
import type { AppConfig } from "../src/config.ts";
import type { Ctx } from "../src/context.ts";
import { openDatabase } from "../src/db/index.ts";
import { createKbService, type KbServiceImpl } from "../src/services/kb.ts";
import type { DigestRunner } from "../src/services/kb-types.ts";
import { FakeLlm, PASSWORD } from "./helpers.ts";

const dirs: string[] = [];

export function tempDir(prefix = "life-kb-"): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
}

export function cleanupTempDirs() {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** 测试里自己跑 git（模拟电脑端），身份和服务器不同 */
export function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(
    ["git", "-c", "user.name=mac", "-c", "user.email=mac@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", ...args],
    { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined } },
  );
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr.toString()}`);
  return r.stdout.toString();
}

export function writeFiles(root: string, files: Record<string, string | Uint8Array>) {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), content);
  }
}

/** 建一个 bare 仓库当远端，放入初始文件；返回 bare 路径 */
export function makeRemote(files: Record<string, string | Uint8Array> = { "README.md": "# vault\n" }): string {
  const base = tempDir("life-remote-");
  const bare = join(base, "vault.git");
  git(base, "init", "-q", "--bare", "-b", "main", bare);
  const work = join(base, "seed");
  git(base, "clone", "-q", bare, work);
  git(work, "checkout", "-q", "-B", "main");
  writeFiles(work, files);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "seed");
  git(work, "push", "-q", "origin", "main");
  return bare;
}

/** 再克隆一份远端（模拟电脑端），返回工作目录 */
export function cloneRemote(bare: string): string {
  const work = join(tempDir("life-mac-"), "vault");
  git(dirname(work), "clone", "-q", bare, work);
  return work;
}

/** 电脑端改文件、提交并推送 */
export function macPush(work: string, files: Record<string, string>, message = "mac edit") {
  git(work, "pull", "-q", "--rebase");
  writeFiles(work, files);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", message);
  git(work, "push", "-q", "origin", "HEAD");
}

export async function makeKb(opts: { remote?: string | null; files?: Record<string, string | Uint8Array>; dir?: string } = {}) {
  const { sqlite } = openDatabase(":memory:");
  const dir = opts.dir ?? join(tempDir(), "vault");
  if (opts.files) {
    mkdirSync(dir, { recursive: true });
    writeFiles(dir, opts.files);
  }
  const kb = createKbService({ dir, remote: opts.remote ?? null, sqlite });
  await kb.init();
  return { kb, dir, sqlite };
}

function testConfig(vaultDir: string | null): AppConfig {
  return {
    password: PASSWORD,
    timeZone: "Asia/Shanghai",
    dayStartHour: 0,
    cookieSecure: false,
    providers: [],
    analyzer: null,
    webDist: null,
    vault: { dir: vaultDir, remote: null, syncIntervalSec: 0 },
    agent: { chat: null, digest: null },
  };
}

/** 带知识库的应用；kb 和业务库共用一个内存 SQLite（和线上一样） */
export async function setupKbApp(
  opts: { files?: Record<string, string | Uint8Array>; digest?: DigestRunner | null; now?: () => Date; remote?: string | null } = {},
) {
  const { db, sqlite } = openDatabase(":memory:");
  const dir = join(tempDir(), "vault");
  if (opts.files) {
    mkdirSync(dir, { recursive: true });
    writeFiles(dir, opts.files);
  }
  const kb: KbServiceImpl = createKbService({ dir, remote: opts.remote ?? null, sqlite, now: opts.now });
  await kb.init();
  const makeDigest = opts.digest === undefined ? undefined : (_ctx: Ctx) => opts.digest ?? null;
  const { app, ctx, idle } = createApp({ db, config: testConfig(dir), llm: new FakeLlm(), now: opts.now, kb, makeDigest });

  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;

  const send = async (method: string, path: string, body?: unknown) => {
    const init: RequestInit = { method, headers: { cookie } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)["content-type"] = "application/json";
    }
    const r = await app.request(path, init);
    const buf = new Uint8Array(await r.arrayBuffer());
    const text = new TextDecoder().decode(buf);
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: r.status, json, bytes: buf, headers: r.headers };
  };

  return { app, ctx, db, sqlite, kb, dir, idle, web: send };
}
