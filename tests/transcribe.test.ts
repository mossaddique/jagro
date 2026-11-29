/**
 * Tests for Gemini audio transcription provider, /transcribe route, and /new UI controls.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getQuotaStatus, getUsage, resetUsage, transcribeAudio } from "../packages/providers/src/index.ts";
import { handle } from "../packages/web/src/server.ts";

type RecordedGeminiRequest = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: {
    contents?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } }[] }[];
  };
};

const recordedGemini: RecordedGeminiRequest[] = [];
let nextGeminiStatuses: number[] = [];
let mockGeminiResponse = {
  segments: [
    { speaker: "Consultant", text: "Good morning, can we inspect the meter cabinet?" },
    { speaker: "Homeowner", text: "Yes, it is right behind the hallway door." },
  ],
};

const mockGeminiServer = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const parsed = raw ? (JSON.parse(raw) as RecordedGeminiRequest["body"]) : {};
    recordedGemini.push({
      method: req.method || "",
      url: req.url || "",
      headers: req.headers,
      body: parsed,
    });
    const status = nextGeminiStatuses.shift() ?? 200;
    if (status !== 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Mock status ${status}` } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify(mockGeminiResponse) }],
            },
          },
        ],
      }),
    );
  });
});

let geminiMockUrl = "";
let tempDir = "";

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function startWebServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      res.statusCode = 500;
      res.end(err.message);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

before(async () => {
  await new Promise<void>((resolve) => mockGeminiServer.listen(0, "127.0.0.1", resolve));
  const port = (mockGeminiServer.address() as { port: number }).port;
  geminiMockUrl = `http://127.0.0.1:${port}/v1beta/models/gemini-4-hydrogen:generateContent`;
  tempDir = mkdtempSync(join(tmpdir(), "jagro-transcribe-test-"));
});

after(() => {
  mockGeminiServer.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("transcribeAudio parses speaker turns, increments quota once, retries 429/503, and writes nothing to disk", async () => {
  const quotaFile = join(tempDir, "quota-provider.json");
  const unusedCacheDir = join(tempDir, "should-stay-empty");
  recordedGemini.length = 0;
  nextGeminiStatuses = [];
  resetUsage();

  await withEnv(
    {
      JAGRO_MODE: "cloud",
      GEMINI_API_KEY: "test-gemini-key",
      JAGRO_GEMINI_GENERATE_URL: geminiMockUrl,
      JAGRO_QUOTA_FILE: quotaFile,
    },
    async () => {
      const audio = Buffer.from("fake-wav-audio-bytes");
      const result = await transcribeAudio(audio, "audio/wav", unusedCacheDir);

      assert.equal(result.provider, "gemini");
      assert.equal(result.segments.length, 2);
      assert.equal(result.segments[0].speaker, "Consultant");
      assert.equal(result.segments[1].speaker, "Homeowner");
      assert.equal(
        result.text,
        "Consultant: Good morning, can we inspect the meter cabinet?\nHomeowner: Yes, it is right behind the hallway door.",
      );

      assert.equal(recordedGemini.length, 1);
      assert.equal(recordedGemini[0].headers["x-goog-api-key"], "test-gemini-key");
      const inlinePart = recordedGemini[0].body.contents?.[0]?.parts?.find((p) => p.inlineData);
      assert.equal(inlinePart?.inlineData?.mimeType, "audio/wav");
      assert.equal(inlinePart?.inlineData?.data, audio.toString("base64"));

      assert.equal(getUsage().model_calls, 1);
      assert.equal(getQuotaStatus().daily_model_calls, 1);
      assert.equal(existsSync(unusedCacheDir), false, "transcribeAudio must never write audio or transcript to cacheDir");

      // Retries 429/503 and still succeeds within max_retries
      nextGeminiStatuses = [429, 200];
      const retryRes = await transcribeAudio(audio, "audio/webm;codecs=opus");
      assert.equal(retryRes.provider, "gemini");
      assert.equal(recordedGemini.length, 3);

      // Enforces 300/day cap
      const today = new Date().toISOString().slice(0, 10);
      writeFileSync(quotaFile, JSON.stringify({ date: today, model_calls: 300 }));
      await assert.rejects(
        () => transcribeAudio(audio, "audio/mp4"),
        /Daily limit of 300 model calls reached/,
      );
    },
  );
  resetUsage();
});

test("/transcribe validates 25 MB limit, empty body, formats, offline/demo guards, and valid audio types", async () => {
  const quotaFile = join(tempDir, "quota-route.json");
  const { server, baseUrl } = await startWebServer();

  try {
    recordedGemini.length = 0;
    nextGeminiStatuses = [];
    resetUsage();

    // Offline mode returns 403
    await withEnv(
      {
        JAGRO_OFFLINE: "1",
        JAGRO_DEMO: "",
        JAGRO_BROWSER_STATE: "",
        JAGRO_HOSTED: "",
      },
      async () => {
        const offlineRes = await fetch(`${baseUrl}/transcribe?filename=clip.m4a`, {
          method: "POST",
          headers: { "content-type": "audio/mp4" },
          body: Buffer.from("abc"),
        });
        assert.equal(offlineRes.status, 403);
      },
    );

    // Demo mode returns 403
    await withEnv(
      {
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "1",
        JAGRO_BROWSER_STATE: "",
        JAGRO_HOSTED: "",
      },
      async () => {
        const demoRes = await fetch(`${baseUrl}/transcribe?filename=clip.m4a`, {
          method: "POST",
          headers: { "content-type": "audio/mp4" },
          body: Buffer.from("abc"),
        });
        assert.equal(demoRes.status, 403);
      },
    );

    // Live route checks
    await withEnv(
      {
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
        JAGRO_BROWSER_STATE: "",
        JAGRO_HOSTED: "",
        JAGRO_MODE: "cloud",
        GEMINI_API_KEY: "test-gemini-key",
        JAGRO_GEMINI_GENERATE_URL: geminiMockUrl,
        JAGRO_QUOTA_FILE: quotaFile,
      },
      async () => {
        // Empty body -> 400
        const emptyRes = await fetch(`${baseUrl}/transcribe?filename=clip.wav`, {
          method: "POST",
          headers: { "content-type": "audio/wav" },
          body: Buffer.alloc(0),
        });
        assert.equal(emptyRes.status, 400);

        // Over 25 MB -> 413 with exact message
        const hugeRes = await fetch(`${baseUrl}/transcribe?filename=huge.wav`, {
          method: "POST",
          headers: { "content-type": "audio/wav" },
          body: Buffer.alloc(25 * 1024 * 1024 + 10),
        });
        assert.equal(hugeRes.status, 413);
        const hugeBody = (await hugeRes.json()) as { error: string };
        assert.equal(hugeBody.error, "Recording is larger than 25 MB. Nothing was saved.");

        // Unsupported format -> 415
        const badTypeRes = await fetch(`${baseUrl}/transcribe?filename=notes.txt`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: Buffer.from("not audio"),
        });
        assert.equal(badTypeRes.status, 415);

        // Valid m4a, mp3, wav, webm (with codecs), and ogg
        const cases: { qs: string; ct: string; expectedMime: string }[] = [
          { qs: "?filename=visit.m4a", ct: "application/octet-stream", expectedMime: "audio/mp4" },
          { qs: "?filename=visit.mp3", ct: "audio/mpeg", expectedMime: "audio/mp3" },
          { qs: "?filename=visit.wav", ct: "audio/x-wav", expectedMime: "audio/wav" },
          { qs: "", ct: "audio/webm;codecs=opus", expectedMime: "audio/webm" },
          { qs: "", ct: "audio/ogg;codecs=opus", expectedMime: "audio/ogg" },
        ];
        for (const c of cases) {
          const prevLen = recordedGemini.length;
          const okRes = await fetch(`${baseUrl}/transcribe${c.qs}`, {
            method: "POST",
            headers: { "content-type": c.ct },
            body: Buffer.from(`sample-${c.expectedMime}`),
          });
          assert.equal(okRes.status, 200);
          const json = (await okRes.json()) as { text: string; segments: unknown[]; provider: string };
          assert.equal(json.provider, "gemini");
          assert.equal(json.segments.length, 2);
          assert.match(json.text, /^Consultant:/);
          const sentMime = recordedGemini[prevLen].body.contents?.[0]?.parts?.find((p) => p.inlineData)?.inlineData?.mimeType;
          assert.equal(sentMime, c.expectedMime);
        }

        // Confirm /new renders recording controls cleanly with hidden attributes and no inline display
        const newHtml = await (await fetch(`${baseUrl}/new`)).text();
        assert.match(newHtml, /id="record-btn"/);
        assert.match(newHtml, /<button[^>]*id="stop-record-btn"[^>]*\bhidden\b/);
        assert.match(newHtml, /<span[^>]*id="record-timer"[^>]*\bhidden\b/);
        assert.doesNotMatch(newHtml, /id="stop-record-btn"[^>]*style="[^"]*display/i);
        assert.doesNotMatch(newHtml, /id="record-timer"[^>]*style="[^"]*display/i);
        assert.match(newHtml, /id="audio-upload"/);
        assert.match(newHtml, /id="audio-status"/);
        assert.match(newHtml, /Transcribing your recording/);
        assert.equal(readdirSync(tempDir).some((f) => /\.(m4a|mp3|wav|webm|ogg)$/i.test(f)), false);
      },
    );
  } finally {
    resetUsage();
    server.close();
  }
});
