// 调 git 命令行。服务器的提交统一用 life-server 身份，不跑钩子、不签名。
export const KB_AUTHOR = { name: "life-server", email: "noreply@life.nebu1a.cloud" };

const BASE_ARGS = [
  "-c", `user.name=${KB_AUTHOR.name}`,
  "-c", `user.email=${KB_AUTHOR.email}`,
  "-c", "core.quotePath=false",
  "-c", "commit.gpgsign=false",
  "-c", "core.hooksPath=/dev/null",
  "-c", "rebase.autoStash=true",
];

export class GitError extends Error {
  constructor(public args: string[], public code: number, public stderr: string) {
    super(`git ${args[0]} 失败（${code}）：${stderr.trim().split("\n").slice(-3).join(" ") || "无输出"}`);
  }
}

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class Git {
  private env: Record<string, string>;
  constructor(
    public cwd: string,
    opts: { sshKey?: string | null; timeoutMs?: number } = {},
  ) {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    // 从 git 钩子里启动时会带这些变量，会把命令指到别的仓库
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete env[k];
    env.GIT_TERMINAL_PROMPT = "0";
    // 路径一律按字面处理，不解释 :(glob) 之类的魔法前缀
    env.GIT_LITERAL_PATHSPECS = "1";
    if (opts.sshKey) {
      const key = `'${opts.sshKey.replace(/'/g, `'\\''`)}'`;
      env.GIT_SSH_COMMAND = `ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;
    }
    this.env = env;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }
  private timeoutMs: number;

  /** 跑 git，不管退出码 */
  async run(args: string[], opts: { cwd?: string } = {}): Promise<GitResult> {
    const proc = Bun.spawn(["git", ...BASE_ARGS, ...args], {
      cwd: opts.cwd ?? this.cwd,
      env: this.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    // 网络操作（ssh）可能卡住，超时就杀掉
    const timer = setTimeout(() => proc.kill(), this.timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 跑 git，非 0 退出码抛 GitError，返回 stdout */
  async ok(args: string[], opts: { cwd?: string } = {}): Promise<string> {
    const r = await this.run(args, opts);
    if (r.code !== 0) throw new GitError(args, r.code, r.stderr || r.stdout);
    return r.stdout;
  }

  /** HEAD 提交；还没有提交时 null */
  async head(): Promise<string | null> {
    const r = await this.run(["rev-parse", "--verify", "-q", "HEAD"]);
    return r.code === 0 ? r.stdout.trim() : null;
  }

  /** 当前分支名（未出生的分支也能拿到） */
  async branch(): Promise<string | null> {
    const r = await this.run(["symbolic-ref", "--short", "-q", "HEAD"]);
    return r.code === 0 ? r.stdout.trim() || null : null;
  }

  /** a..b 之间改动过的文件（含删除）；-z 输出，中文路径不转义 */
  async changedBetween(a: string, b: string): Promise<string[]> {
    const out = await this.ok(["diff", "--name-only", "--no-renames", "-z", a, b]);
    return out.split("\0").filter(Boolean);
  }

  /** 一次 git log 拿到每个文件最后一次提交的时间 */
  async lastCommitTimes(): Promise<Map<string, string>> {
    const out = await this.ok(["log", "-z", "--name-only", "--no-renames", "--format=%x01%cI"]);
    const times = new Map<string, string>();
    for (const rec of out.split("\x01")) {
      if (!rec) continue;
      const [date, ...names] = rec.split("\0");
      if (!date) continue;
      const iso = new Date(date).toISOString();
      for (const raw of names) {
        const name = raw.replace(/^\n+/, "");
        if (name && !times.has(name)) times.set(name, iso);
      }
    }
    return times;
  }
}
