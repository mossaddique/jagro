/**
 * Tavily rule-source lookup. Queries the Tavily Search API for authoritative
 * regulation and standard references, caching each result by SHA-256 hash.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, countCacheHit, countSearchCall, getUsage, loadEnv } from "./index.ts";

export type TavilyItem = {
  title: string;
  url: string;
  content: string;
  score?: number;
};

export type TavilyStatus =
  | { ok: true; key: string }
  | { ok: false; reason: string };

export type RuleSourceResult =
  | { ok: true; url: string; title: string; results: TavilyItem[] }
  | { ok: false; reason: string };

/**
 * Checks whether Tavily can be called. Returns { ok: false, reason } if no key is set.
 */
export function tavilyStatus(): TavilyStatus {
  loadEnv();
  const key = process.env.TAVILY_API_KEY?.trim() ?? "";
  if (!key) {
    return { ok: false, reason: "No TAVILY_API_KEY in environment or .env; rule-source lookups are disabled." };
  }
  return { ok: true, key };
}

/**
 * Looks up an authoritative rule source URL for a query using Tavily Search API.
 * Results are cached under cacheDir by SHA-256 query hash.
 * If TAVILY_API_KEY is empty, returns { ok: false, reason }.
 * Enforces max_search_calls_per_day from config/models.json.
 */
export async function lookupRuleSource(query: string, cacheDir: string): Promise<RuleSourceResult> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ok: false, reason: "Query cannot be empty." };
  }

  const hash = createHash("sha256").update(trimmed).digest("hex");
  const cacheFile = join(cacheDir, `tavily-${hash}.json`);

  if (existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as RuleSourceResult;
      countCacheHit();
      return cached;
    } catch {
      // Fall through if cached file is corrupted
    }
  }

  const status = tavilyStatus();
  if (!status.ok) {
    return { ok: false, reason: status.reason };
  }

  const cfg = config();
  const limit = cfg.limits?.max_search_calls_per_day ?? 30;
  if (getUsage().search_calls >= limit) {
    return {
      ok: false,
      reason: `Cap of ${limit} search calls per day reached. Nothing more was sent. Raise it in config/models.json if this is expected.`,
    };
  }

  const baseUrl = process.env.TAVILY_BASE_URL || "https://api.tavily.com";
  countSearchCall();

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/search`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Authorization": `Bearer ${status.key}`,
      },
      body: JSON.stringify({
        query: trimmed,
        search_depth: "basic",
        max_results: 3,
      }),
    });
  } catch (err) {
    return {
      ok: false,
      reason: `The Tavily service at ${baseUrl} could not be reached: ${(err as Error).message}`,
    };
  }

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    return {
      ok: false,
      reason: `Tavily call failed with status ${res.status}: ${detail}`,
    };
  }

  let data: { results?: Array<{ title?: string; url?: string; content?: string }> };
  try {
    data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
  } catch {
    return { ok: false, reason: "Tavily search reply did not contain valid JSON." };
  }

  const rawResults = data.results || [];
  const results: TavilyItem[] = rawResults
    .filter((r): r is { title?: string; url: string; content?: string } => typeof r.url === "string" && r.url.length > 0)
    .map((r) => ({
      title: r.title || "",
      url: r.url,
      content: r.content || "",
    }));

  if (results.length === 0) {
    return { ok: false, reason: `No search results found for query: "${trimmed}"` };
  }

  const best = results[0];
  const out: RuleSourceResult = {
    ok: true,
    url: best.url,
    title: best.title,
    results,
  };

  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(out, null, 2), "utf8");

  return out;
}
