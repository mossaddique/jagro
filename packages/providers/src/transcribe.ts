/**
 * Audio transcription via Gemini generateContent with inlineData.
 * Raw audio bytes and raw transcripts are kept strictly in memory and never cached to disk.
 */
import {
  canMakeModelCall,
  config,
  endpointFor,
  loadEnv,
  parseJson,
  recordCompletedModelCall,
  reserveModelCall,
} from "./index.ts";

export type TranscribeSegment = {
  speaker: string;
  text: string;
};

export type TranscribeResult = {
  text: string;
  segments: TranscribeSegment[];
  provider: "gemini";
};

const MIME_ALIASES: Record<string, string> = {
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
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

const TRANSCRIBE_PROMPT =
  'Transcribe this site visit conversation verbatim in the spoken language. Return JSON matching {"segments":[{"speaker":"Consultant"|"Homeowner","text":"..."}]}. Preserve speaker turns in order using "Consultant" and "Homeowner". Do not translate or summarize. If no speech is audible, return {"segments":[]}.';

type GeminiGenerateResponse = {
  candidates?: {
    content?: {
      parts?: { text?: string }[];
    };
  }[];
};

function normalizeAudioMime(mimeType: string): string {
  const base = mimeType.split(";")[0].trim().toLowerCase();
  const mapped = MIME_ALIASES[base];
  if (!mapped) {
    throw new Error(`Unsupported audio format "${mimeType}". Use m4a, mp3, wav, webm, or ogg.`);
  }
  return mapped;
}

function normalizeSpeaker(raw: unknown, index: number): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^homeowner$/i.test(trimmed)) return "Homeowner";
    if (/^consultant$/i.test(trimmed)) return "Consultant";
    if (/^[A-Za-z][A-Za-z0-9 ]{0,23}$/.test(trimmed)) return trimmed;
  }
  return index % 2 === 0 ? "Consultant" : "Homeowner";
}

function parseSegments(rawText: string): TranscribeSegment[] {
  const parsed = parseJson(rawText) as { segments?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.segments)) {
    throw new Error("The transcription response did not include a segments list.");
  }
  const segments: TranscribeSegment[] = [];
  for (const entry of parsed.segments) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as { speaker?: unknown; text?: unknown };
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) continue;
    segments.push({
      speaker: normalizeSpeaker(rec.speaker, segments.length),
      text,
    });
  }
  return segments;
}

/**
 * Transcribes an audio buffer via Gemini generateContent, enforcing the daily model call cap
 * and returning speaker-turn formatted text without writing audio or transcripts to disk.
 */
export async function transcribeAudio(
  audioBytes: Buffer,
  mimeType: string,
  _cacheDir?: string,
): Promise<TranscribeResult> {
  void _cacheDir;
  if (!Buffer.isBuffer(audioBytes) || audioBytes.length === 0) {
    throw new Error("Audio recording is empty. Nothing was sent.");
  }

  const normalizedMime = normalizeAudioMime(mimeType);
  loadEnv();
  const cfg = config();
  const ep = endpointFor("listen");
  if (!ep.ok) {
    throw new Error(ep.reason);
  }

  const url =
    process.env.JAGRO_GEMINI_GENERATE_URL?.trim() ||
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ep.model)}:generateContent`;

  const requestBody = JSON.stringify({
    contents: [
      {
        role: "user",
        parts: [
          { text: TRANSCRIBE_PROMPT },
          {
            inlineData: {
              mimeType: normalizedMime,
              data: audioBytes.toString("base64"),
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          segments: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                speaker: { type: "STRING", enum: ["Consultant", "Homeowner"] },
                text: { type: "STRING" },
              },
              required: ["speaker", "text"],
            },
          },
        },
        required: ["segments"],
      },
    },
  });

  const limits = cfg.limits;
  let lastError = "";
  for (let attempt = 0; attempt <= limits.max_retries; attempt++) {
    if (!canMakeModelCall(limits.max_model_calls_per_day)) {
      throw new Error(
        `Daily limit of ${limits.max_model_calls_per_day} model calls reached. Nothing more was sent today. Saved visits remain available.`,
      );
    }
    const release = reserveModelCall();
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": ep.key,
        },
        body: requestBody,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      release();
      const name = (err as Error).name;
      if (name === "TimeoutError" || name === "AbortError") {
        lastError = "The transcription service timed out.";
        if (attempt < limits.max_retries) {
          await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
          continue;
        }
        throw new Error(`${lastError} Gave up after ${limits.max_retries + 1} tries.`);
      }
      throw new Error("The transcription service could not be reached. Check the connection.");
    }
    release();
    recordCompletedModelCall();

    if (res.status === 429 || res.status === 503) {
      lastError = `The transcription service answered ${res.status}.`;
      if (attempt < limits.max_retries) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
        continue;
      }
      throw new Error(`${lastError} Gave up after ${limits.max_retries + 1} tries. Try again later.`);
    }
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      throw new Error(`Audio transcription failed with status ${res.status}: ${detail}`);
    }

    const payload = (await res.json()) as GeminiGenerateResponse;
    const rawText = (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? "")
      .join("")
      .trim();
    if (!rawText) {
      throw new Error("The transcription call returned no content.");
    }

    let segments: TranscribeSegment[];
    try {
      segments = parseSegments(rawText);
    } catch {
      throw new Error("The transcription call did not return valid speaker turns.");
    }

    const text = segments.map((s) => `${s.speaker}: ${s.text}`).join("\n");
    return { text, segments, provider: "gemini" };
  }

  throw new Error(`${lastError} Gave up after ${limits.max_retries + 1} tries. Try again later.`);
}
