/**
 * The one module allowed to make outside calls. It caches results on disk by content
 * hash, counts every call, enforces the daily caps in config/models.json, and talks to
 * any OpenAI-compatible chat endpoint: Gemini's compatibility endpoint in cloud mode, or a
 * llama.cpp server on this machine in local mode.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Usage } from "../../pipeline/src/types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export type Stage = "perceive" | "listen" | "verify" | "map";
export type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Endpoint = { baseUrl: string; keyEnv: string; listenStyle?: "whole" | "pairs"; models: Record<Stage, string> };
type Config = { mode: string; endpoints: Record<string, Endpoint>; limits: { max_model_calls_per_day: number; max_search_calls_per_day: number; max_retries: number }; verify_max_photos: number };

const usage: Usage = { model_calls: 0, search_calls: 0, cache_hits: 0 };

/** Call counts for this process. Every command prints them. */
export function getUsage(): Usage {
  return { ...usage };
}

/** Records that a stage output was read from disk instead of being recomputed. */
export function countCacheHit(n = 1): void {
  usage.cache_hits += n;
}

/** Records that a model call was made. */
export function countModelCall(n = 1): void {
  usage.model_calls += n;
}

/** Records one outside search call made to Tavily. */
export function countSearchCall(n = 1): void {
  usage.search_calls += n;
}

/** Resets usage counters (useful for unit tests). */
export function resetUsage(): void {
  usage.model_calls = 0;
  usage.search_calls = 0;
  usage.cache_hits = 0;
}

/** Reads KEY=value lines from .env into the environment, without overriding what is set. */
export function loadEnv(): void {
  const file = join(ROOT, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] !== undefined && process.env[m[1]] === undefined) {
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[m[1]] = val;
    }
  }
}

export function config(): Config {
  return JSON.parse(readFileSync(join(ROOT, "config", "models.json"), "utf8")) as Config;
}

/** The endpoint for a stage in the current mode, or the plain reason it cannot be used. */
export function endpointFor(stage: Stage): { ok: true; baseUrl: string; model: string; key: string; mode: string; listenStyle: "whole" | "pairs" } | { ok: false; reason: string } {
  loadEnv();
  const cfg = config();
  const mode = process.env.JAGRO_MODE || cfg.mode;
  const ep = cfg.endpoints[mode];
  if (!ep) return { ok: false, reason: `Unknown mode "${mode}". Use cloud or local.` };
  const baseUrl = process.env.JAGRO_BASE_URL || ep.baseUrl;
  const key = ep.keyEnv ? process.env[ep.keyEnv] ?? "" : "";
  if (ep.keyEnv && !key) return { ok: false, reason: `No ${ep.keyEnv} in .env, so the ${stage} stage cannot call out in ${mode} mode.` };
  const model = process.env[`JAGRO_MODEL_${stage.toUpperCase()}`] || ep.models[stage];
  if (!model || model === "TO SET") return { ok: false, reason: `No model set for ${stage} in config/models.json (${mode} mode).` };
  return { ok: true, baseUrl, model, key, mode, listenStyle: (process.env.JAGRO_LISTEN_STYLE as "whole" | "pairs" | undefined) || ep.listenStyle || "whole" };
}

/** Pulls the JSON object out of a model reply, tolerating code fences around it. */
export function parseJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(cleaned);
}

type Reply = { choices?: { message?: { content?: string; tool_calls?: { function: { name: string; arguments: unknown } }[] } }[] };

/** Sends one request, counting it, with retries when the service is busy and a stop at the daily cap. */
async function post(stage: Stage, ep: { baseUrl: string; key: string }, body: string): Promise<Reply> {
  const limits = config().limits;
  let lastError = "";
  for (let attempt = 0; attempt <= limits.max_retries; attempt++) {
    if (usage.model_calls >= limits.max_model_calls_per_day) throw new Error(`Cap of ${limits.max_model_calls_per_day} model calls reached. Nothing more was sent. Raise it in config/models.json if this is expected.`);
    let res: Response;
    try {
      res = await fetch(`${ep.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...(ep.key ? { authorization: `Bearer ${ep.key}` } : {}) }, body });
    } catch {
      throw new Error(`The model service at ${ep.baseUrl} could not be reached for the ${stage} stage. Check the connection, or that the local server is running.`);
    }
    usage.model_calls += 1;
    if (res.status === 429 || res.status === 503) {
      lastError = `The model service answered ${res.status}.`;
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      continue;
    }
    if (!res.ok) throw new Error(`The ${stage} call failed with status ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as Reply;
  }
  throw new Error(`${lastError} Gave up after ${limits.max_retries + 1} tries. Try again later or switch mode.`);
}

function cached(stage: string, cacheKey: unknown, model: string, cacheDir: string): { file: string; hit: unknown } {
  const hash = createHash("sha256").update(stage).update(JSON.stringify(cacheKey)).update(model).digest("hex").slice(0, 32);
  const file = join(cacheDir, `${stage}-${hash}.json`);
  if (!existsSync(file)) return { file, hit: undefined };
  usage.cache_hits += 1;
  return { file, hit: JSON.parse(readFileSync(file, "utf8")) };
}

function save(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
}

function logCall(cacheDir: string, entry: Record<string, unknown>): void {
  mkdirSync(cacheDir, { recursive: true });
  appendFileSync(join(cacheDir, "calls.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
}

/**
 * One structured chat call for a stage, at most once per distinct `cacheKey`. The result
 * is stored under `cacheDir`. Throws a plain message when the stage cannot call out.
 */
export async function ask(stage: Stage, cacheKey: unknown, cacheDir: string, system: string, parts: Part[], schema: object): Promise<unknown> {
  const ep = endpointFor(stage);
  const { file, hit } = cached(stage, cacheKey, ep.ok ? ep.model : "", cacheDir);
  if (hit !== undefined) return hit;
  if (!ep.ok) throw new Error(ep.reason);
  const data = await post(stage, ep, JSON.stringify({
    model: ep.model, temperature: 0,
    messages: [{ role: "system", content: system }, { role: "user", content: parts }],
    response_format: { type: "json_schema", json_schema: { name: stage, schema, strict: false } },
  }));
  logCall(cacheDir, { stage, model: ep.model, system, prompt: parts.map((p) => (p.type === "text" ? p.text : "[image]")) });
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error(`The ${stage} call returned no content.`);
  let parsed: unknown;
  try { parsed = parseJson(content); } catch { throw new Error(`The ${stage} call did not return valid JSON. Nothing was saved.`); }
  save(file, parsed);
  return parsed;
}

export type ToolCall = { name: string; arguments: Record<string, unknown> };

/** One tool-calling chat call, cached like `ask`. Returns the calls the model made, in order. */
export async function askTools(stage: Stage, cacheKey: unknown, cacheDir: string, system: string, user: string, tools: object[]): Promise<ToolCall[]> {
  const ep = endpointFor(stage);
  const { file, hit } = cached(`${stage}-tools`, cacheKey, ep.ok ? ep.model : "", cacheDir);
  if (hit !== undefined) return hit as ToolCall[];
  if (!ep.ok) throw new Error(ep.reason);
  const data = await post(stage, ep, JSON.stringify({ model: ep.model, temperature: 0, messages: [{ role: "system", content: system }, { role: "user", content: user }], tools, tool_choice: "required" }));
  logCall(cacheDir, { stage, model: ep.model, system, prompt: user });
  const calls: ToolCall[] = (data.choices?.[0]?.message?.tool_calls ?? []).map((c) => {
    let args: unknown = c.function.arguments;
    if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
    return { name: c.function.name, arguments: (args ?? {}) as Record<string, unknown> };
  });
  save(file, calls);
  return calls;
}

export * from "./vonage.ts";
export * from "./vonage-sms.ts";
export { gradiumStatus, beforeYouLeaveSpeech, synthesizeSpeech, findCachedSpeech, type GradiumStatus } from "./gradium.ts";
export * from "./clickhouse.ts";
export { tavilyStatus, lookupRuleSource, type TavilyStatus, type RuleSourceResult, type TavilyItem } from "./tavily.ts";
