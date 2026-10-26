// 服务器端 LLM：直接 fetch，不引 SDK。测试里用假实现替换 LlmClient。
import type { z } from "zod";
import type { ProviderConfig } from "../config.ts";

export interface LlmRequest {
  system: string;
  user: string;
}

export interface LlmClient {
  /** 返回模型的原始文本输出 */
  complete(provider: ProviderConfig, req: LlmRequest): Promise<string>;
}

const TIMEOUT_MS = 60_000;

/** 连接、TLS 握手这类网络错误重试的次数。HTTP 错误和超时不重试 */
const NETWORK_RETRIES = 2;

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  let res: Response | undefined;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof DOMException && err.name === "TimeoutError";
      if (timedOut || attempt >= NETWORK_RETRIES) throw err;
      await Bun.sleep(500 * (attempt + 1));
    }
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`响应不是 JSON：${text.slice(0, 200)}`);
  }
}

export const fetchLlm: LlmClient = {
  async complete(p, req) {
    if (p.type === "openai") {
      const base = p.baseUrl.replace(/\/+$/, "");
      const data = (await postJson(
        `${base}/chat/completions`,
        { authorization: `Bearer ${p.apiKey}` },
        {
          model: p.model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          response_format: { type: "json_object" },
          temperature: 0.3,
        },
      )) as { choices?: Array<{ message?: { content?: string | null } }> };
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw new Error("响应里没有 choices[0].message.content");
      return content;
    }
    const base = (p.baseUrl || "https://api.anthropic.com").replace(/\/+$/, "");
    const data = (await postJson(
      `${base}/v1/messages`,
      { "x-api-key": p.apiKey, "anthropic-version": "2023-06-01" },
      {
        model: p.model,
        max_tokens: 2048,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
      },
    )) as { content?: Array<{ type: string; text?: string }> };
    const text = (data.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
    if (!text) throw new Error("响应里没有文本内容");
    return text;
  },
};

/** 从模型输出里抠出 JSON：去掉 ``` 围栏，取第一个 { 到最后一个 } */
export function extractJson(text: string): unknown {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("模型输出里找不到 JSON 对象");
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    throw new Error("模型输出的 JSON 解析失败");
  }
}

export async function completeJson<T extends z.ZodType>(
  llm: LlmClient,
  provider: ProviderConfig,
  req: LlmRequest,
  schema: T,
): Promise<z.output<T>> {
  const raw = await llm.complete(provider, req);
  const parsed = schema.safeParse(extractJson(raw));
  if (!parsed.success) {
    throw new Error(`模型输出不符合格式：${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}
