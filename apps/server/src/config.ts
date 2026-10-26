// 读取环境变量。index.ts 和 cli.ts 共用。
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");

export const providerConfigSchema = z.object({
  name: z.string().min(1),
  type: z.enum(["openai", "anthropic"]),
  baseUrl: z.string().default(""),
  apiKey: z.string().min(1),
  model: z.string().min(1),
});
export type ProviderConfig = z.infer<typeof providerConfigSchema>;

export interface AppConfig {
  password: string;
  timeZone: string;
  dayStartHour: number;
  cookieSecure: boolean;
  providers: ProviderConfig[];
  /** 粗分析用的 provider name；null 表示用第一家 */
  analyzer: string | null;
  /** 前端构建产物目录；null 或不存在时不托管 */
  webDist: string | null;
}

export class ConfigError extends Error {}

/**
 * `bun run dev` 会把 cwd 切到 apps/server，Bun 不会自动读仓库根目录的 .env，
 * 这里补读一次。已有的环境变量优先。
 */
export function loadRootEnv(env: Record<string, string | undefined> = process.env) {
  const file = join(REPO_ROOT, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1]!;
    let value = m[2]!;
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (env[key] === undefined) env[key] = value;
  }
}

function loadProviders(env: Record<string, string | undefined>): ProviderConfig[] {
  let raw: unknown = [];
  let from = "";
  if (env.LLM_PROVIDERS?.trim()) {
    from = "LLM_PROVIDERS";
    try {
      raw = JSON.parse(env.LLM_PROVIDERS);
    } catch {
      throw new ConfigError("LLM_PROVIDERS 不是合法 JSON");
    }
  } else {
    const file = join(REPO_ROOT, "config/llm.json");
    if (!existsSync(file)) return [];
    from = file;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new ConfigError(`${file} 不是合法 JSON`);
    }
  }
  const parsed = z.array(providerConfigSchema).safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(`${from} 格式不对：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  const names = new Set<string>();
  for (const p of parsed.data) {
    if (names.has(p.name)) throw new ConfigError(`${from} 里 provider name 重复：${p.name}`);
    names.add(p.name);
  }
  return parsed.data;
}

export function resolveDatabasePath(env: Record<string, string | undefined>): string {
  const p = env.DATABASE_PATH?.trim();
  if (!p) return join(REPO_ROOT, "data/life.db");
  if (p === ":memory:" || isAbsolute(p)) return p;
  return join(REPO_ROOT, p);
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const password = env.APP_PASSWORD ?? "";
  if (!password) throw new ConfigError("没有设置 APP_PASSWORD（网页登录密码），服务不能启动。请在 .env 里设置。");

  const timeZone = env.TZ_NAME?.trim() || "Asia/Shanghai";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
  } catch {
    throw new ConfigError(`TZ_NAME 无效：${timeZone}`);
  }

  const dayStartHour = env.DAY_START_HOUR?.trim() ? Number(env.DAY_START_HOUR) : 0;
  if (!Number.isInteger(dayStartHour) || dayStartHour < 0 || dayStartHour > 23) {
    throw new ConfigError("DAY_START_HOUR 应为 0-23 的整数");
  }

  const providers = loadProviders(env);
  const analyzer = env.LLM_ANALYZER?.trim() || null;
  if (analyzer && !providers.some((p) => p.name === analyzer)) {
    throw new ConfigError(`LLM_ANALYZER=${analyzer} 不在已配置的 provider 里`);
  }

  return {
    password,
    timeZone,
    dayStartHour,
    cookieSecure: env.COOKIE_SECURE === "true",
    providers,
    analyzer,
    webDist: join(REPO_ROOT, "apps/web/dist"),
  };
}
