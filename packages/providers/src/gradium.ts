/**
 * Gradium text-to-speech integration.
 * Converts the "Before you leave the site" checklist summary into spoken audio,
 * caching .wav output on disk by content hash.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Filled, FilledItem } from "../../pipeline/src/types.ts";
import { canMakeModelCall, config, countCacheHit, getUsage, loadEnv, recordCompletedModelCall, reserveModelCall } from "./index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type GradiumStatus =
  | { ok: true; enabled: true; baseUrl: string; voiceId: string }
  | { ok: false; enabled: false; reason: string };

/**
 * Checks whether Gradium is configured in the environment.
 */
export function gradiumStatus(): GradiumStatus {
  loadEnv();
  const key = process.env.GRADIUM_API_KEY;
  if (!key || !key.trim()) {
    return {
      ok: false,
      enabled: false,
      reason: "No GRADIUM_API_KEY in .env, so text-to-speech is offline.",
    };
  }
  const baseUrl = (process.env.GRADIUM_BASE_URL || "https://eu.api.gradium.ai").replace(/\/+$/, "");
  const voiceId = process.env.GRADIUM_VOICE_ID || "YTpq7expH9539ERJ";
  return { ok: true, enabled: true, baseUrl, voiceId };
}

// A signature is always a person's job and an empty notes field is not a gap, so neither counts as open.
const isOpen = (i: FilledItem) =>
  i.status !== "filled" && i.type !== "Signature" && !(i.type === "Freetext" && i.status === "missing");

function cleanSentence(s: string): string {
  const trimmed = s.trim();
  if (!trimmed) return "";
  if (trimmed.endsWith(".") || trimmed.endsWith("?") || trimmed.endsWith("!")) {
    return trimmed;
  }
  return `${trimmed}.`;
}

function getItemSeriousnessRank(
  id: string,
  item: FilledItem,
  highFlags: { topic?: string; rule?: string; text: string }[],
): number {
  const lowerId = id.toLowerCase();
  const lowerTitle = (item.title ?? "").toLowerCase();
  const lowerReason = (item.reason ?? "").toLowerCase();

  // Tier 1: High flags / safety & unusable blurry photos first
  const matchesHighFlag = highFlags.some(
    (f) =>
      (f.topic && lowerId.includes(f.topic.toLowerCase())) ||
      (f.rule && lowerId.includes(f.rule.toLowerCase())) ||
      (f.topic && lowerTitle.includes(f.topic.toLowerCase())) ||
      (f.text && lowerTitle.includes(f.text.toLowerCase())),
  );
  const isSafety = /safety|hazard|asbestos|meter[-_ ]?cabinet|main[-_ ]?fuse|electrical|fuse|fire|gas/.test(
    `${lowerId} ${lowerTitle}`,
  );
  const isBlurryPhoto =
    item.type === "Image" &&
    /blur|unusable|not usable|unreadable|quality|clear photo|clear/.test(lowerReason);

  if (matchesHighFlag || isSafety || isBlurryPhoto) {
    return 1;
  }

  // Tier 2: Source conflicts
  if (item.status === "conflict") {
    return 2;
  }

  // Tier 4: Admin questions (competing offers, listed heritage status, ownership, timing, etc.)
  const isAdmin = /interest|ownership|owner|tenant|listed|heritage|denkmal|timing|offer|competing|decision|budget|price|notes|contact|authority|customer/.test(
    `${lowerId} ${lowerTitle}`,
  );
  if (isAdmin) {
    return 4;
  }

  // Tier 3: Missing photos & technical items
  return 3;
}

/**
 * Builds a concise, plain-spoken summary of the open items before leaving the site.
 * Plain facts first, no wit or jokes on risk flags, ending with
 * "Nothing is left open. This visit is ready to plan." when open count is 0 and no high flags remain.
 */
export function beforeYouLeaveSpeech(filled: Filled): string {
  const highFlags = (filled.flags ?? []).filter(
    (f, idx) =>
      f.level === "high" &&
      !(
        filled.seenFlags?.includes(f.rule) ||
        filled.seenFlags?.includes(idx) ||
        filled.seenFlags?.includes(String(idx))
      ),
  );

  const openItems: { id: string; item: FilledItem; originalIndex: number }[] = [];
  const order = filled.order ?? Object.keys(filled.items ?? {});
  for (let idx = 0; idx < order.length; idx++) {
    const id = order[idx];
    const item = filled.items?.[id];
    if (item && isOpen(item)) {
      openItems.push({ id, item, originalIndex: idx });
    }
  }

  if (openItems.length === 0 && highFlags.length === 0) {
    return "Nothing is left open. This visit is ready to plan.";
  }

  // Sort open items by seriousness (stable sort using original index for ties)
  openItems.sort((a, b) => {
    const rankA = getItemSeriousnessRank(a.id, a.item, highFlags);
    const rankB = getItemSeriousnessRank(b.id, b.item, highFlags);
    if (rankA !== rankB) return rankA - rankB;
    return a.originalIndex - b.originalIndex;
  });

  const totalOpen = openItems.length + highFlags.length;
  const countSentence =
    totalOpen === 1
      ? "1 thing is still open before you leave."
      : `${totalOpen} things are still open before you leave.`;

  const flagLines = highFlags.map((f) => `High flag: ${cleanSentence(f.text)}`);

  const compact = openItems.length > 6;
  const maxItems = compact ? 4 : openItems.length;
  const selectedItems = openItems.slice(0, maxItems);
  const selectedFlags = compact ? flagLines.slice(0, 2) : flagLines;

  const openLines: string[] = [];
  for (const { item } of selectedItems) {
    if (item.type === "Image") {
      const reason = !compact && item.reason ? ` ${cleanSentence(item.reason)}` : "";
      openLines.push(`Photo: take ${item.title}.${reason}`);
    } else if (item.status === "missing") {
      openLines.push(`Ask: ${cleanSentence(item.title)}`);
    } else if (item.status === "conflict") {
      openLines.push(`Check ${item.title.replace(/[.?]+$/, "")}: the sources disagree.`);
    } else {
      openLines.push(`Check ${item.title.replace(/[.?]+$/, "")}: the reading is unsure.`);
    }
  }

  const parts: string[] = [countSentence];
  if (selectedFlags.length > 0) {
    parts.push(...selectedFlags);
  }
  if (openLines.length > 0) {
    parts.push(...openLines);
  }
  if (compact && openItems.length > maxItems) {
    parts.push(`Plus ${openItems.length - maxItems} more open items in the checklist.`);
  }

  let topLabel = "";
  if (openItems.length > 0) {
    topLabel = openItems[0].item.title.replace(/[.?]+$/, "").trim();
  } else if (highFlags.length > 0) {
    topLabel = (highFlags[0].topic || highFlags[0].rule || highFlags[0].text)
      .replace(/[.?]+$/, "")
      .trim();
  }

  if (topLabel) {
    parts.push(`Start with this: ${topLabel}.`);
  }

  return parts.join(" ");
}

/**
 * Looks for cached speech audio on disk by SHA-256 hash of (text, voiceId, model).
 * Returns the Buffer if cached, or null if not found.
 * Makes 0 HTTP requests and works even when GRADIUM_API_KEY is unset.
 */
export function findCachedSpeech(
  text: string,
  voiceId?: string,
  cacheDir?: string,
): Buffer | null {
  const vid = voiceId || process.env.GRADIUM_VOICE_ID || "YTpq7expH9539ERJ";
  const model = process.env.GRADIUM_MODEL || "default";

  const hash = createHash("sha256")
    .update(text)
    .update(vid)
    .update(model)
    .digest("hex");

  const candidates: string[] = [];
  if (cacheDir) {
    candidates.push(join(cacheDir, `${hash}.wav`));
  }
  candidates.push(join(ROOT, ".cache", "gradium", `${hash}.wav`));
  candidates.push(join(process.cwd(), ".cache", "gradium", `${hash}.wav`));

  for (const file of candidates) {
    if (existsSync(file)) {
      countCacheHit();
      return readFileSync(file);
    }
  }
  return null;
}

/**
 * Synthesizes speech from text using Gradium TTS.
 * Caches .wav audio on disk under cacheDir by SHA-256 of (text, voiceId, model).
 */
export async function synthesizeSpeech(
  text: string,
  cacheDir: string,
): Promise<{ audio: Buffer; contentType: string; cached: boolean }> {
  const voiceId = process.env.GRADIUM_VOICE_ID || "YTpq7expH9539ERJ";
  const model = process.env.GRADIUM_MODEL || "default";

  const hash = createHash("sha256")
    .update(text)
    .update(voiceId)
    .update(model)
    .digest("hex");
  const file = join(cacheDir, `${hash}.wav`);

  if (existsSync(file)) {
    countCacheHit();
    const audio = readFileSync(file);
    return { audio, contentType: "audio/wav", cached: true };
  }

  const cachedBuffer = findCachedSpeech(text, voiceId, cacheDir);
  if (cachedBuffer) {
    return { audio: cachedBuffer, contentType: "audio/wav", cached: true };
  }

  const status = gradiumStatus();
  if (!status.ok) {
    throw new Error(status.reason);
  }

  const limits = config().limits;
  const key = process.env.GRADIUM_API_KEY!;
  const url = `${status.baseUrl}/api/post/speech/tts`;
  let lastError = "";

  for (let attempt = 0; attempt <= limits.max_retries; attempt++) {
    if (!canMakeModelCall(limits.max_model_calls_per_day)) {
      throw new Error(`Daily limit of ${limits.max_model_calls_per_day} model calls reached. Nothing more was sent today. Saved visits remain available.`);
    }
    const release = reserveModelCall();

    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": key,
        },
        body: JSON.stringify({
          text,
          voice_id: status.voiceId,
          output_format: "wav",
          only_audio: true,
        }),
      });
    } catch {
      release();
      throw new Error(`The Gradium service at ${status.baseUrl} could not be reached.`);
    }
    release();
    recordCompletedModelCall();

    if (res.status === 429 || res.status === 503) {
      lastError = `The Gradium service answered ${res.status}.`;
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      continue;
    }

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`Gradium TTS failed with status ${res.status}: ${errorText.slice(0, 200)}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    const audio = Buffer.from(arrayBuffer);
    const contentType = res.headers.get("content-type") || "audio/wav";

    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(file, audio);

    return { audio, contentType, cached: false };
  }

  throw new Error(`${lastError} Gave up after ${limits.max_retries + 1} tries.`);
}
