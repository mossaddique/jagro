import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Filled } from "../../pipeline/src/types.ts";
import { beforeYouLeaveSpeech, findCachedSpeech, gradiumStatus } from "../../providers/src/index.ts";
import { applyBrowserState, findVisitDir, isBrowserState, resolveBaseFilled } from "./browser-state.ts";
import type { RouteContext } from "./routes.ts";

/**
 * Handles cached replay of speech summaries in hosted demo mode when Gradium is disabled.
 * When cached audio is found, serves 200 audio/wav with x-jagro-cache: hit at 0 model calls.
 * Otherwise returns false so built-in routes handle live TTS, offline, empty keys, or demo modes.
 */
export async function speechRoute(ctx: RouteContext): Promise<boolean> {
  if (ctx.method !== "POST") return false;
  if (ctx.path.length !== 3 || ctx.path[0] !== "visits" || ctx.path[2] !== "aloud") return false;

  const status = gradiumStatus();
  const enabled = "enabled" in status ? status.enabled : status.ok;
  if (!ctx.isHostedDemo || enabled) return false;

  const id = ctx.path[1];
  const visitDir = findVisitDir(id, ctx.root, ctx.visitsDir) ?? join(ctx.visitsDir, id);
  const fPath = join(visitDir, "filled.json");

  let base: Filled | null = null;
  if (existsSync(fPath)) {
    try {
      base = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    } catch {}
  } else if (isBrowserState()) {
    base = resolveBaseFilled(visitDir);
  }

  const filled = applyBrowserState(visitDir, id, base, ctx.req);
  if (!filled) return false;

  const text = beforeYouLeaveSpeech(filled);
  const visitCacheDir = join(visitDir, ".cache", "gradium");
  const cached = findCachedSpeech(text, undefined, visitCacheDir);

  if (!cached) return false;

  ctx.send(ctx.res, 200, cached, "audio/wav", { "x-jagro-cache": "hit" });
  return true;
}
