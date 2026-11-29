/**
 * POST /transcribe route handler.
 * Accepts in-memory audio up to 25 MB, validates supported formats,
 * enforces offline/demo mode guards, and returns Gemini speaker-turn text.
 */
import { extname } from "node:path";
import { transcribeAudio } from "../../providers/src/index.ts";
import { isBrowserState } from "./browser-state.ts";
import type { RouteContext } from "./routes.ts";

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  ".m4a": "audio/mp4",
  ".mp3": "audio/mp3",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
};

const CT_TO_MIME: Record<string, string> = {
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/aac": "audio/mp4",
  "audio/mpeg": "audio/mp3",
  "audio/mp3": "audio/mp3",
  "audio/wav": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/webm": "audio/webm",
  "video/webm": "audio/webm",
  "audio/ogg": "audio/ogg",
};

function resolveAudioMime(filename: string, contentTypeHeader: string | undefined): string | null {
  const ext = extname(filename.trim()).toLowerCase();
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  const baseCt = (contentTypeHeader ?? "").split(";")[0].trim().toLowerCase();
  if (baseCt && CT_TO_MIME[baseCt]) return CT_TO_MIME[baseCt];
  return null;
}

/** Handles POST /transcribe requests without persisting uploaded audio to disk. */
export async function transcribeRoute(ctx: RouteContext): Promise<boolean> {
  if (ctx.method !== "POST" || ctx.path.length !== 1 || ctx.path[0] !== "transcribe") {
    return false;
  }

  if (ctx.isDemo || isBrowserState()) {
    ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
    return true;
  }

  if (ctx.isOffline) {
    ctx.json(ctx.res, 403, { error: "Audio transcription is switched off in offline mode." });
    return true;
  }

  const declaredLen = Number(ctx.req.headers["content-length"] || 0);
  if (declaredLen > MAX_AUDIO_BYTES) {
    ctx.req.resume();
    ctx.json(ctx.res, 413, { error: "Recording is larger than 25 MB. Nothing was saved." });
    return true;
  }

  let body: Buffer;
  try {
    body = await ctx.readBody(ctx.req, MAX_AUDIO_BYTES, "Recording is larger than 25 MB. Nothing was saved.");
  } catch {
    ctx.json(ctx.res, 413, { error: "Recording is larger than 25 MB. Nothing was saved." });
    return true;
  }

  if (body.length === 0) {
    ctx.json(ctx.res, 400, { error: "Recording is empty. Nothing was sent." });
    return true;
  }

  const filename = ctx.url.searchParams.get("filename") ?? "";
  const ctHeader = typeof ctx.req.headers["content-type"] === "string" ? ctx.req.headers["content-type"] : undefined;
  const mime = resolveAudioMime(filename, ctHeader);
  if (!mime) {
    ctx.json(ctx.res, 415, { error: "Unsupported audio format. Use m4a, mp3, wav, webm, or ogg." });
    return true;
  }

  try {
    const result = await transcribeAudio(body, mime);
    ctx.json(ctx.res, 200, result);
  } catch (err) {
    const message = (err as Error).message || "Could not transcribe the recording.";
    const status = /Daily limit/i.test(message) ? 429 : 503;
    ctx.json(ctx.res, status, { error: message });
  }
  return true;
}
