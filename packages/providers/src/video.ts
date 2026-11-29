/**
 * Walkthrough video review via Gemini Files API + Interactions API.
 * Uploads video transiently, extracts transcript and still-frame moments,
 * counts 1 call against the daily model cap, and always deletes the remote file.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canMakeModelCall,
  config,
  endpointFor,
  loadEnv,
  parseJson,
  recordCompletedModelCall,
  reserveModelCall,
} from "./index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_VIDEO_MOMENTS = 15;
const MAX_MOMENTS_PER_SUBJECT = 2;
const MAX_VIDEO_SEARCH_MATCHES = 5;
const VIDEO_SESSION_TTL_MS = 20 * 60 * 1000;
const DEFAULT_VIDEO_MODEL = "gemini-4-hydrogen";
const DEFAULT_POLL_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;
const INTERACTIONS_API_REVISION = "2026-05-20";

export type VideoTranscriptEntry = {
  timeSeconds: number;
  speaker: "Consultant" | "Homeowner" | "Unknown";
  text: string;
};

export type VideoMoment = {
  timeSeconds: number;
  subject: string;
  reason: string;
};

export type VideoReviewResult = {
  transcript: VideoTranscriptEntry[];
  moments: VideoMoment[];
  provider: "gemini";
  videoSessionId?: string;
};

export type VideoSearchMatch = {
  timeSeconds: number;
  reason: string;
};

type RetainedVideoEntry = {
  fileName: string;
  fileUri: string;
  mimeType: string;
  apiKey: string;
  filesBaseUrl: string;
  interactionsUrl: string;
  model: string;
  timer: ReturnType<typeof setTimeout>;
};

const retainedVideoFiles = new Map<string, RetainedVideoEntry>();

export const VIDEO_SEARCH_SCHEMA = {
  type: "object",
  required: ["matches"],
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        required: ["timeSeconds", "reason"],
        properties: {
          timeSeconds: { type: "number" },
          reason: { type: "string" },
        },
      },
    },
  },
} as const;

export const VIDEO_REPLY_SCHEMA = {
  type: "object",
  required: ["transcript", "moments"],
  properties: {
    transcript: {
      type: "array",
      items: {
        type: "object",
        required: ["timeSeconds", "speaker", "text"],
        properties: {
          timeSeconds: { type: "number" },
          speaker: { type: "string", enum: ["Consultant", "Homeowner", "Unknown"] },
          text: { type: "string" },
        },
      },
    },
    moments: {
      type: "array",
      items: {
        type: "object",
        required: ["timeSeconds", "subject", "reason"],
        properties: {
          timeSeconds: { type: "number" },
          subject: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
} as const;

const VIDEO_MIME_ALIASES: Record<string, string> = {
  "video/mp4": "video/mp4",
  "video/quicktime": "video/quicktime",
  "video/webm": "video/webm",
};

/** Formats a video timestamp in seconds as M:SS (for example 84 -> "1:24"). */
export function formatVideoClock(timeSeconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(timeSeconds) ? timeSeconds : 0));
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

/** Builds a photo filename encoding the subject slug and video timestamp. */
export function videoFrameFilename(subject: string, timeSeconds: number, duplicateIndex = 0): string {
  const baseSlug =
    subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "frame";
  const total = Math.max(0, Math.floor(Number.isFinite(timeSeconds) ? timeSeconds : 0));
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, "0");
  const dupPart = duplicateIndex > 0 ? `-${duplicateIndex + 1}` : "";
  return `${baseSlug}${dupPart}-video-${mins}m${secs}s.jpg`;
}

/** Extracts a user-facing video timestamp label from a captured video frame filename. */
export function videoFrameLabelFromFilename(filename: string): string | null {
  const match = filename.trim().match(/-video-(\d+)m(\d{2})s\.[a-z0-9]+$/i);
  if (!match) return null;
  return `From the video at ${Number(match[1])}:${match[2]}`;
}

function normalizeSpeaker(raw: unknown): "Consultant" | "Homeowner" | "Unknown" {
  if (typeof raw !== "string") {
    throw new Error("Transcript speaker must be a string.");
  }
  const lower = raw.trim().toLowerCase();
  if (lower === "consultant") return "Consultant";
  if (lower === "homeowner") return "Homeowner";
  if (lower === "unknown") return "Unknown";
  throw new Error(`Invalid transcript speaker "${raw}".`);
}

/** Validates and normalizes the structured JSON reply from walkthrough video review. */
export function validateVideoReply(raw: unknown): VideoReviewResult {
  const parsed = typeof raw === "string" ? parseJson(raw) : raw;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Video review reply must be a JSON object.");
  }
  const obj = parsed as { transcript?: unknown; moments?: unknown };
  if (!Array.isArray(obj.transcript) || !Array.isArray(obj.moments)) {
    throw new Error("Video review reply must contain transcript and moments arrays.");
  }

  const transcript: VideoTranscriptEntry[] = [];
  for (const entry of obj.transcript) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Each transcript entry must be an object.");
    }
    const rec = entry as { timeSeconds?: unknown; speaker?: unknown; text?: unknown };
    if (typeof rec.timeSeconds !== "number" || !Number.isFinite(rec.timeSeconds) || rec.timeSeconds < 0) {
      throw new Error("Transcript entry timeSeconds must be a non-negative finite number.");
    }
    const speaker = normalizeSpeaker(rec.speaker);
    if (typeof rec.text !== "string") {
      throw new Error("Transcript entry text must be a string.");
    }
    const text = rec.text.trim();
    if (!text) continue;
    transcript.push({ timeSeconds: rec.timeSeconds, speaker, text });
  }

  const moments: VideoMoment[] = [];
  const subjectCounts = new Map<string, number>();
  for (const entry of obj.moments) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Each moment entry must be an object.");
    }
    const rec = entry as { timeSeconds?: unknown; subject?: unknown; reason?: unknown };
    if (typeof rec.timeSeconds !== "number" || !Number.isFinite(rec.timeSeconds) || rec.timeSeconds < 0) {
      throw new Error("Moment timeSeconds must be a non-negative finite number.");
    }
    if (typeof rec.subject !== "string" || !rec.subject.trim()) {
      throw new Error("Moment subject must be a non-empty string.");
    }
    if (typeof rec.reason !== "string" || !rec.reason.trim()) {
      throw new Error("Moment reason must be a non-empty string.");
    }

    const subject = rec.subject.trim();
    const reason = rec.reason.trim();
    const normSubject = subject.toLowerCase();
    const count = subjectCounts.get(normSubject) ?? 0;
    if (count >= MAX_MOMENTS_PER_SUBJECT) continue;
    if (moments.length >= MAX_VIDEO_MOMENTS) continue;
    subjectCounts.set(normSubject, count + 1);
    moments.push({ timeSeconds: rec.timeSeconds, subject, reason });
  }

  return { transcript, moments, provider: "gemini" };
}

/** Validates and normalizes up to 5 video search match replies. */
export function validateVideoSearchReply(raw: unknown): VideoSearchMatch[] {
  const parsed = typeof raw === "string" ? parseJson(raw) : raw;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Video search reply must be a JSON object.");
  }
  const obj = parsed as { matches?: unknown };
  if (!Array.isArray(obj.matches)) {
    throw new Error("Video search reply must contain a matches array.");
  }

  const matches: VideoSearchMatch[] = [];
  for (const entry of obj.matches) {
    if (matches.length >= MAX_VIDEO_SEARCH_MATCHES) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Each video search match must be an object.");
    }
    const rec = entry as { timeSeconds?: unknown; reason?: unknown };
    if (typeof rec.timeSeconds !== "number" || !Number.isFinite(rec.timeSeconds) || rec.timeSeconds < 0) {
      throw new Error("Video search match timeSeconds must be a non-negative finite number.");
    }
    if (typeof rec.reason !== "string" || !rec.reason.trim()) {
      throw new Error("Video search match reason must be a non-empty string.");
    }
    matches.push({ timeSeconds: rec.timeSeconds, reason: rec.reason.trim() });
  }
  return matches;
}

function normalizeVideoMime(mimeType: string): string {
  const base = mimeType.split(";")[0].trim().toLowerCase();
  const mapped = VIDEO_MIME_ALIASES[base];
  if (!mapped) {
    throw new Error(`Unsupported video format "${mimeType}". Use mp4, mov, or webm.`);
  }
  return mapped;
}

function normalizeRemoteFileName(rawName: string): string {
  const cleaned = rawName.trim().replace(/^\/+/, "");
  if (!cleaned) throw new Error("Gemini Files API returned an empty file name.");
  return cleaned.startsWith("files/") ? cleaned : `files/${cleaned}`;
}

type FilePayload = {
  file?: { name?: string; uri?: string; state?: string; error?: { message?: string } };
  name?: string;
  uri?: string;
  state?: string;
  error?: { message?: string };
};

function unpackFilePayload(payload: FilePayload): { name: string; uri: string; state: string; errorMsg?: string } {
  const rec = payload.file ?? payload;
  return {
    name: typeof rec.name === "string" ? rec.name : "",
    uri: typeof rec.uri === "string" ? rec.uri : "",
    state: typeof rec.state === "string" ? rec.state : "",
    errorMsg: typeof rec.error?.message === "string" ? rec.error.message : undefined,
  };
}

function collectTextParts(items: unknown, out: string[]): void {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (typeof item === "string") {
      if (item.trim()) out.push(item);
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const rec = item as { type?: unknown; text?: unknown; parts?: unknown; content?: unknown; outputs?: unknown };
    if (typeof rec.text === "string" && rec.text.trim()) {
      out.push(rec.text);
    }
    collectTextParts(rec.parts, out);
    collectTextParts(rec.outputs, out);
    if (Array.isArray(rec.content)) {
      collectTextParts(rec.content, out);
    } else if (typeof rec.content === "string" && rec.content.trim()) {
      out.push(rec.content);
    }
  }
}

function extractInteractionsText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const rec = payload as {
    steps?: { type?: unknown; text?: unknown; parts?: unknown; content?: unknown; outputs?: unknown }[];
    outputs?: unknown;
    output_text?: unknown;
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };

  if (Array.isArray(rec.steps)) {
    const out: string[] = [];
    for (const step of rec.steps) {
      if (!step || typeof step !== "object") continue;
      if (step.type !== "model_output") continue;
      if (typeof step.text === "string" && step.text.trim()) out.push(step.text);
      collectTextParts(step.parts, out);
      collectTextParts(step.outputs, out);
      if (Array.isArray(step.content)) collectTextParts(step.content, out);
      else if (typeof step.content === "string" && step.content.trim()) out.push(step.content);
    }
    if (out.length > 0) return out.join("").trim();
  }

  if (Array.isArray(rec.outputs)) {
    const out: string[] = [];
    collectTextParts(rec.outputs, out);
    if (out.length > 0) return out.join("").trim();
  }

  if (typeof rec.output_text === "string" && rec.output_text.trim()) {
    return rec.output_text.trim();
  }

  const fallback = (rec.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  return fallback;
}

async function deleteRemoteFile(filesBaseUrl: string, fileName: string, apiKey: string): Promise<void> {
  try {
    await fetch(`${filesBaseUrl}/${fileName}`, {
      method: "DELETE",
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {}
}

type InteractionsCallOpts = {
  interactionsUrl: string;
  apiKey: string;
  model: string;
  fileUri: string;
  mimeType: string;
  prompt: string;
  schema: object;
  limits: { max_model_calls_per_day: number; max_retries: number };
  actionLabel: string;
};

async function callVideoInteractions(opts: InteractionsCallOpts): Promise<string> {
  const requestBody = JSON.stringify({
    model: opts.model,
    store: false,
    input: [
      { type: "video", uri: opts.fileUri, mime_type: opts.mimeType },
      { type: "text", text: opts.prompt },
    ],
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: opts.schema,
    },
  });

  let lastError = "";
  for (let attempt = 0; attempt <= opts.limits.max_retries; attempt++) {
    if (!canMakeModelCall(opts.limits.max_model_calls_per_day)) {
      throw new Error(
        `Daily limit of ${opts.limits.max_model_calls_per_day} model calls reached. Nothing more was sent today. Saved visits remain available.`,
      );
    }
    const release = reserveModelCall();
    let res: Response;
    try {
      res = await fetch(opts.interactionsUrl, {
        method: "POST",
        headers: {
          "x-goog-api-key": opts.apiKey,
          "content-type": "application/json",
          "Api-Revision": INTERACTIONS_API_REVISION,
        },
        body: requestBody,
        signal: AbortSignal.timeout(180_000),
      });
    } catch (err) {
      release();
      const name = (err as Error).name;
      if (name === "TimeoutError" || name === "AbortError") {
        lastError = `The ${opts.actionLabel} service timed out.`;
        if (attempt < opts.limits.max_retries) {
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
        throw new Error(`${lastError} Gave up after ${opts.limits.max_retries + 1} tries.`);
      }
      throw new Error(`The ${opts.actionLabel} service could not be reached. Check the connection.`);
    }
    release();
    recordCompletedModelCall();

    if (res.status === 429 || res.status === 503) {
      lastError = `The ${opts.actionLabel} service answered ${res.status}.`;
      if (attempt < opts.limits.max_retries) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
      throw new Error(`${lastError} Gave up after ${opts.limits.max_retries + 1} tries. Try again later.`);
    }
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      throw new Error(`Walkthrough ${opts.actionLabel} failed with status ${res.status}: ${detail}`);
    }

    const payload = (await res.json()) as unknown;
    const rawText = extractInteractionsText(payload);
    if (!rawText) {
      throw new Error(`The ${opts.actionLabel} call returned no content.`);
    }
    return rawText;
  }

  throw new Error(`${lastError} Gave up after ${opts.limits.max_retries + 1} tries. Try again later.`);
}

/**
 * Releases a retained walkthrough video session, clearing its TTL timer and
 * deleting the remote file from the Gemini Files API.
 */
export async function releaseWalkthroughVideo(videoSessionId: string): Promise<boolean> {
  const id = typeof videoSessionId === "string" ? videoSessionId.trim() : "";
  if (!id) return false;
  const entry = retainedVideoFiles.get(id);
  if (!entry) return false;
  clearTimeout(entry.timer);
  retainedVideoFiles.delete(id);
  await deleteRemoteFile(entry.filesBaseUrl, entry.fileName, entry.apiKey);
  return true;
}

/**
 * Asks the retained walkthrough video for up to 5 moments matching a natural-language query,
 * counting 1 call against the daily model cap.
 */
export async function askWalkthroughVideo(videoSessionId: string, query: string): Promise<VideoSearchMatch[]> {
  const id = typeof videoSessionId === "string" ? videoSessionId.trim() : "";
  if (!id) {
    throw new Error("Video session ID is required.");
  }
  const trimmedQuery = typeof query === "string" ? query.trim() : "";
  if (!trimmedQuery) {
    throw new Error("Search query is required.");
  }
  const entry = retainedVideoFiles.get(id);
  if (!entry) {
    throw new Error("Walkthrough video session expired or was not found.");
  }

  loadEnv();
  const limits = config().limits;
  const prompt =
    "Find up to 5 moments in this walkthrough video matching this search query: " +
    JSON.stringify(trimmedQuery) +
    ". Return only what is clearly visible or audible in the video. Each match needs timeSeconds and one short sentence reason. Return an empty matches list if nothing matches.";

  const rawText = await callVideoInteractions({
    interactionsUrl: entry.interactionsUrl,
    apiKey: entry.apiKey,
    model: entry.model,
    fileUri: entry.fileUri,
    mimeType: entry.mimeType,
    prompt,
    schema: VIDEO_SEARCH_SCHEMA,
    limits,
    actionLabel: "video search",
  });
  return validateVideoSearchReply(rawText);
}

/**
 * Uploads a walkthrough video to the Gemini Files API, waits until ACTIVE, calls the
 * Interactions API once against the daily model cap, validates the structured JSON reply,
 * and deletes the remote file unless keepRemoteFile is true and analysis succeeds.
 */
export async function analyzeWalkthroughVideo(
  videoBytes: Buffer,
  mimeType: string,
  opts?: { keepRemoteFile?: boolean },
): Promise<VideoReviewResult> {
  if (!Buffer.isBuffer(videoBytes) || videoBytes.length === 0) {
    throw new Error("Video file is empty. Nothing was sent.");
  }
  if (videoBytes.length > MAX_VIDEO_BYTES) {
    throw new Error("Walkthrough video is larger than 100 MB. Nothing was saved.");
  }

  const normalizedMime = normalizeVideoMime(mimeType);
  loadEnv();
  const cfg = config();
  const ep = endpointFor("listen");
  const apiKey = process.env.GEMINI_API_KEY?.trim() || (ep.ok ? ep.key : "");
  if (!apiKey) {
    throw new Error(ep.ok ? "No GEMINI_API_KEY in .env, so walkthrough video analysis cannot call out." : ep.reason);
  }

  const limits = cfg.limits;
  if (!canMakeModelCall(limits.max_model_calls_per_day)) {
    throw new Error(
      `Daily limit of ${limits.max_model_calls_per_day} model calls reached. Nothing more was sent today. Saved visits remain available.`,
    );
  }

  const model = process.env.JAGRO_MODEL_VIDEO?.trim() || DEFAULT_VIDEO_MODEL;
  const filesUploadUrl =
    process.env.JAGRO_GEMINI_FILES_UPLOAD_URL?.trim() ||
    "https://generativelanguage.googleapis.com/upload/v1beta/files";
  const filesBaseUrl = (
    process.env.JAGRO_GEMINI_FILES_BASE_URL?.trim() ||
    "https://generativelanguage.googleapis.com/v1beta"
  ).replace(/\/+$/, "");
  const interactionsUrl =
    process.env.JAGRO_GEMINI_INTERACTIONS_URL?.trim() ||
    "https://generativelanguage.googleapis.com/v1beta/interactions";
  const pollMsRaw = Number(process.env.JAGRO_VIDEO_POLL_MS);
  const pollMs = Number.isFinite(pollMsRaw) && pollMsRaw >= 0 ? pollMsRaw : DEFAULT_POLL_INTERVAL_MS;
  const promptText = readFileSync(join(ROOT, "prompts", "video.md"), "utf8").trim();

  // Step 1: Start resumable upload to Gemini Files API.
  const startRes = await fetch(filesUploadUrl, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(videoBytes.length),
      "X-Goog-Upload-Header-Content-Type": normalizedMime,
      "content-type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: "walkthrough-video" } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!startRes.ok) {
    const detail = (await startRes.text()).slice(0, 200);
    throw new Error(`Video upload initialization failed with status ${startRes.status}: ${detail}`);
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Video upload service did not return a resumable upload URL.");
  }

  // Step 2: Upload bytes and finalize.
  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(videoBytes.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: new Uint8Array(videoBytes),
    signal: AbortSignal.timeout(180_000),
  });
  if (!uploadRes.ok) {
    const detail = (await uploadRes.text()).slice(0, 200);
    throw new Error(`Video upload failed with status ${uploadRes.status}: ${detail}`);
  }
  const uploadInfo = unpackFilePayload((await uploadRes.json()) as FilePayload);
  const fileName = normalizeRemoteFileName(uploadInfo.name);
  let fileUri = uploadInfo.uri;
  let fileState = uploadInfo.state;
  let retained = false;

  try {
    // Step 3: Poll until remote file state reaches ACTIVE.
    const deadline = Date.now() + DEFAULT_POLL_TIMEOUT_MS;
    while (fileState !== "ACTIVE") {
      if (fileState === "FAILED") {
        throw new Error(uploadInfo.errorMsg || "Video processing failed on Gemini Files API.");
      }
      if (Date.now() >= deadline) {
        throw new Error("Video processing timed out before the file became active.");
      }
      if (pollMs > 0) {
        await new Promise((r) => setTimeout(r, pollMs));
      }
      const pollRes = await fetch(`${filesBaseUrl}/${fileName}`, {
        method: "GET",
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(30_000),
      });
      if (!pollRes.ok) {
        const detail = (await pollRes.text()).slice(0, 200);
        throw new Error(`Video status check failed with status ${pollRes.status}: ${detail}`);
      }
      const pollInfo = unpackFilePayload((await pollRes.json()) as FilePayload);
      if (pollInfo.uri) fileUri = pollInfo.uri;
      fileState = pollInfo.state;
      if (fileState === "FAILED") {
        throw new Error(pollInfo.errorMsg || "Video processing failed on Gemini Files API.");
      }
    }

    if (!fileUri) {
      throw new Error("Gemini Files API did not return a file URI.");
    }

    // Step 4: Call Interactions API once, counting against the daily cap.
    const rawText = await callVideoInteractions({
      interactionsUrl,
      apiKey,
      model,
      fileUri,
      mimeType: normalizedMime,
      prompt: promptText,
      schema: VIDEO_REPLY_SCHEMA,
      limits,
      actionLabel: "video review",
    });
    const result = validateVideoReply(rawText);

    if (opts?.keepRemoteFile === true) {
      const videoSessionId = randomUUID();
      const timer = setTimeout(() => {
        void releaseWalkthroughVideo(videoSessionId);
      }, VIDEO_SESSION_TTL_MS);
      timer.unref?.();
      retainedVideoFiles.set(videoSessionId, {
        fileName,
        fileUri,
        mimeType: normalizedMime,
        apiKey,
        filesBaseUrl,
        interactionsUrl,
        model,
        timer,
      });
      retained = true;
      return { ...result, videoSessionId };
    }

    return result;
  } finally {
    if (!retained) {
      await deleteRemoteFile(filesBaseUrl, fileName, apiKey);
    }
  }
}
