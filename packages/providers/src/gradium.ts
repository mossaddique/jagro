/**
 * Gradium text-to-speech integration.
 * Converts the "Before you leave the site" checklist summary into spoken audio,
 * caching .wav output on disk by content hash.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Filled, FilledItem } from "../../pipeline/src/types.ts";
import { config, countCacheHit, countModelCall, getUsage, loadEnv } from "./index.ts";

export type GradiumStatus =
  | { ok: true; baseUrl: string; voiceId: string }
  | { ok: false; reason: string };

/**
 * Checks whether Gradium is configured in the environment.
 */
export function gradiumStatus(): GradiumStatus {
  loadEnv();
  const key = process.env.GRADIUM_API_KEY;
  if (!key || !key.trim()) {
    return {
      ok: false,
      reason: "No GRADIUM_API_KEY in .env, so text-to-speech is offline.",
    };
  }
  const baseUrl = (process.env.GRADIUM_BASE_URL || "https://eu.api.gradium.ai").replace(/\/+$/, "");
  const voiceId = process.env.GRADIUM_VOICE_ID || "YTpq7expH9539ERJ";
  return { ok: true, baseUrl, voiceId };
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

/**
 * Builds a concise, plain-spoken summary of the open items before leaving the site.
 * Plain facts first, no wit or jokes on risk flags, ending with
 * "Nothing left open. You can leave." when open count is 0.
 */
export function beforeYouLeaveSpeech(filled: Filled): string {
  const highFlags = (filled.flags ?? []).filter((f) => f.level === "high");
  const flagLines = highFlags.map((f) => `Risk flag: ${cleanSentence(f.text)}`);

  const openLines: string[] = [];
  for (const id of filled.order ?? []) {
    const item = filled.items?.[id];
    if (!item || !isOpen(item)) continue;

    if (item.type === "Image") {
      const reason = item.reason ? ` ${cleanSentence(item.reason)}` : "";
      openLines.push(`Photo: take ${item.title}.${reason}`);
    } else if (item.status === "missing") {
      openLines.push(`Ask: ${cleanSentence(item.title)}`);
    } else if (item.status === "conflict") {
      openLines.push(`Check ${item.title.replace(/[.?]+$/, "")}: the sources disagree.`);
    } else {
      openLines.push(`Check ${item.title.replace(/[.?]+$/, "")}: the reading is unsure.`);
    }
  }

  const parts: string[] = [];
  if (flagLines.length > 0) {
    parts.push(...flagLines);
  }

  if (openLines.length === 0) {
    parts.push("Nothing left open. You can leave.");
    return parts.join(" ");
  }

  const countWord = openLines.length === 1 ? "1 thing" : `${openLines.length} things`;
  parts.push(`${countWord} to capture before leaving:`);
  parts.push(...openLines);

  return parts.join(" ");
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

  const status = gradiumStatus();
  if (!status.ok) {
    throw new Error(status.reason);
  }

  const limits = config().limits;
  const key = process.env.GRADIUM_API_KEY!;
  const url = `${status.baseUrl}/api/post/speech/tts`;
  let lastError = "";

  for (let attempt = 0; attempt <= limits.max_retries; attempt++) {
    if (getUsage().model_calls >= limits.max_model_calls_per_day) {
      throw new Error(`Cap of ${limits.max_model_calls_per_day} model calls reached. Nothing more was sent.`);
    }
    countModelCall();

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
      throw new Error(`The Gradium service at ${status.baseUrl} could not be reached.`);
    }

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
