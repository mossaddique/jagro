/**
 * Tests for walkthrough video review provider, /video-intake route, /new UI controls,
 * and "From the video at M:SS" evidence labels on visit pages.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fill } from "../packages/pipeline/src/fill.ts";
import type { Filled } from "../packages/pipeline/src/types.ts";
import {
  analyzeWalkthroughVideo,
  askWalkthroughVideo,
  formatVideoClock,
  getQuotaStatus,
  getUsage,
  MAX_VIDEO_BYTES,
  releaseWalkthroughVideo,
  resetUsage,
  validateVideoReply,
  validateVideoSearchReply,
  VIDEO_SEARCH_SCHEMA,
  videoFrameFilename,
  videoFrameLabelFromFilename,
} from "../packages/providers/src/index.ts";
import { handle } from "../packages/web/src/server.ts";

const ROOT = join(import.meta.dirname, "..");

type RecordedMockCall = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  bodyText: string;
  bodyLength: number;
};

const recordedCalls: RecordedMockCall[] = [];
let pollStates: string[] = [];
let nextInteractionStatus = 200;
let mockInteractionPayload: unknown = {
  steps: [
    {
      type: "model_output",
      parts: [
        {
          type: "text",
          text: JSON.stringify({
            transcript: [
              { timeSeconds: 12, speaker: "Consultant", text: "Let us look inside the meter cabinet." },
              { timeSeconds: 84, speaker: "Homeowner", text: "The main meter was replaced last year." },
            ],
            moments: [
              { timeSeconds: 84, subject: "Meter cabinet", reason: "Clear view of the open meter cabinet." },
            ],
          }),
        },
      ],
    },
  ],
};

const mockGeminiServer = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const rawBuf = Buffer.concat(chunks);
    const bodyText = rawBuf.toString("utf8");
    const urlPath = req.url || "";
    recordedCalls.push({
      method: req.method || "",
      url: urlPath,
      headers: req.headers,
      bodyText,
      bodyLength: rawBuf.length,
    });

    if (req.method === "POST" && urlPath === "/upload/v1beta/files") {
      res.writeHead(200, {
        "content-type": "application/json",
        "x-goog-upload-url": `${mockBaseUrl}/upload/session-123`,
      });
      res.end(JSON.stringify({}));
      return;
    }

    if (req.method === "POST" && urlPath === "/upload/session-123") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          file: {
            name: "files/video-abc123",
            uri: "https://generativelanguage.googleapis.com/v1beta/files/video-abc123",
            state: "PROCESSING",
          },
        }),
      );
      return;
    }

    if (req.method === "GET" && urlPath === "/v1beta/files/video-abc123") {
      const state = pollStates.shift() ?? "ACTIVE";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: "files/video-abc123",
          uri: "https://generativelanguage.googleapis.com/v1beta/files/video-abc123",
          state,
        }),
      );
      return;
    }

    if (req.method === "DELETE" && urlPath === "/v1beta/files/video-abc123") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({}));
      return;
    }

    if (req.method === "POST" && urlPath === "/v1beta/interactions") {
      if (nextInteractionStatus !== 200) {
        res.writeHead(nextInteractionStatus, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `Mock error ${nextInteractionStatus}` } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(mockInteractionPayload));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: `Unhandled mock path ${req.method} ${urlPath}` } }));
  });
});

let mockBaseUrl = "";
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
  mockBaseUrl = `http://127.0.0.1:${port}`;
  tempDir = mkdtempSync(join(tmpdir(), "jagro-video-test-"));
});

after(() => {
  mockGeminiServer.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("validateVideoReply validates entries, enforces max 2 per subject and max 15 moments, and rejects invalid shapes", () => {
  const manyMoments = Array.from({ length: 20 }, (_, i) => ({
    timeSeconds: i * 5,
    subject: i < 4 ? "Roof South" : `Subject ${i}`,
    reason: `Clear frame ${i}.`,
  }));

  const valid = validateVideoReply(
    JSON.stringify({
      transcript: [
        { timeSeconds: 4, speaker: "consultant", text: "Looking at the roof." },
        { timeSeconds: 9, speaker: "Homeowner", text: "   " },
        { timeSeconds: 15, speaker: "UNKNOWN", text: "Tile roof from 1998." },
      ],
      moments: manyMoments,
    }),
  );

  assert.equal(valid.provider, "gemini");
  assert.equal(valid.transcript.length, 2);
  assert.equal(valid.transcript[0].speaker, "Consultant");
  assert.equal(valid.transcript[1].speaker, "Unknown");
  assert.equal(valid.moments.length, 15);
  assert.equal(valid.moments.filter((m) => m.subject.toLowerCase() === "roof south").length, 2);

  assert.throws(() => validateVideoReply({ transcript: [] }), /transcript and moments arrays/);
  assert.throws(() => validateVideoReply({ moments: [] }), /transcript and moments arrays/);
  assert.throws(
    () =>
      validateVideoReply({
        transcript: [{ timeSeconds: -1, speaker: "Consultant", text: "hi" }],
        moments: [],
      }),
    /non-negative finite number/,
  );
  assert.throws(
    () =>
      validateVideoReply({
        transcript: [{ timeSeconds: 1, speaker: "Neighbor", text: "hi" }],
        moments: [],
      }),
    /Invalid transcript speaker/,
  );
  assert.throws(
    () =>
      validateVideoReply({
        transcript: [],
        moments: [{ timeSeconds: 2, subject: "  ", reason: "Clear." }],
      }),
    /subject must be a non-empty string/,
  );
  assert.throws(
    () =>
      validateVideoReply({
        transcript: [],
        moments: [{ timeSeconds: 2, subject: "Roof", reason: "" }],
      }),
    /reason must be a non-empty string/,
  );
});

test("formatVideoClock, videoFrameFilename, and videoFrameLabelFromFilename round-trip timestamps", () => {
  assert.equal(formatVideoClock(84), "1:24");
  assert.equal(formatVideoClock(5), "0:05");
  assert.equal(videoFrameFilename("Meter cabinet", 84), "meter-cabinet-video-1m24s.jpg");
  assert.equal(videoFrameFilename("Meter cabinet", 84, 1), "meter-cabinet-2-video-1m24s.jpg");
  assert.equal(videoFrameLabelFromFilename("meter-cabinet-video-1m24s.jpg"), "From the video at 1:24");
  assert.equal(videoFrameLabelFromFilename("meter-cabinet-2-video-1m24s.jpg"), "From the video at 1:24");
  assert.equal(videoFrameLabelFromFilename("photo-01.jpg"), null);
});

test("analyzeWalkthroughVideo uploads via Files API, polls PROCESSING -> ACTIVE, calls interactions once, deletes remote file, and enforces daily cap", async () => {
  const quotaFile = join(tempDir, "quota-video.json");
  recordedCalls.length = 0;
  pollStates = ["PROCESSING", "ACTIVE"];
  nextInteractionStatus = 200;
  resetUsage();

  await withEnv(
    {
      JAGRO_MODE: "cloud",
      GEMINI_API_KEY: "test-video-key",
      JAGRO_GEMINI_FILES_UPLOAD_URL: `${mockBaseUrl}/upload/v1beta/files`,
      JAGRO_GEMINI_FILES_BASE_URL: `${mockBaseUrl}/v1beta`,
      JAGRO_GEMINI_INTERACTIONS_URL: `${mockBaseUrl}/v1beta/interactions`,
      JAGRO_VIDEO_POLL_MS: "1",
      JAGRO_QUOTA_FILE: quotaFile,
    },
    async () => {
      const bytes = Buffer.from("fake-mp4-video-bytes");
      const result = await analyzeWalkthroughVideo(bytes, "video/mp4");
      assert.equal(result.provider, "gemini");
      assert.equal(result.transcript.length, 2);
      assert.equal(result.moments.length, 1);
      assert.equal(result.moments[0].timeSeconds, 84);

      assert.deepEqual(
        recordedCalls.map((c) => `${c.method} ${c.url}`),
        [
          "POST /upload/v1beta/files",
          "POST /upload/session-123",
          "GET /v1beta/files/video-abc123",
          "GET /v1beta/files/video-abc123",
          "POST /v1beta/interactions",
          "DELETE /v1beta/files/video-abc123",
        ],
      );

      const startCall = recordedCalls[0];
      assert.equal(startCall.headers["x-goog-api-key"], "test-video-key");
      assert.equal(startCall.headers["x-goog-upload-protocol"], "resumable");
      assert.equal(startCall.headers["x-goog-upload-command"], "start");
      assert.equal(startCall.headers["x-goog-upload-header-content-length"], String(bytes.length));
      assert.equal(startCall.headers["x-goog-upload-header-content-type"], "video/mp4");

      const uploadCall = recordedCalls[1];
      assert.equal(uploadCall.headers["x-goog-upload-offset"], "0");
      assert.equal(uploadCall.headers["x-goog-upload-command"], "upload, finalize");
      assert.equal(uploadCall.bodyLength, bytes.length);

      const interCall = recordedCalls[4];
      assert.equal(interCall.headers["x-goog-api-key"], "test-video-key");
      assert.equal(interCall.headers["api-revision"], "2026-05-20");
      const interBody = JSON.parse(interCall.bodyText) as {
        model: string;
        store: boolean;
        input: { type: string; uri?: string; mime_type?: string }[];
      };
      assert.equal(interBody.model, "gemini-4-hydrogen");
      assert.equal(interBody.store, false);
      assert.equal(interBody.input[0].type, "video");
      assert.equal(interBody.input[0].uri, "https://generativelanguage.googleapis.com/v1beta/files/video-abc123");
      assert.equal(interBody.input[0].mime_type, "video/mp4");

      assert.equal(getUsage().model_calls, 1);
      assert.equal(getQuotaStatus().daily_model_calls, 1);

      // Remote file is still deleted when interactions fails
      recordedCalls.length = 0;
      pollStates = ["ACTIVE"];
      nextInteractionStatus = 400;
      await assert.rejects(() => analyzeWalkthroughVideo(bytes, "video/webm"), /status 400/);
      assert.equal(recordedCalls.some((c) => c.method === "DELETE" && c.url === "/v1beta/files/video-abc123"), true);

      // Daily cap blocks BEFORE uploading
      recordedCalls.length = 0;
      const today = new Date().toISOString().slice(0, 10);
      writeFileSync(quotaFile, JSON.stringify({ date: today, model_calls: 300 }));
      await assert.rejects(() => analyzeWalkthroughVideo(bytes, "video/mp4"), /Daily limit of 300 model calls reached/);
      assert.equal(recordedCalls.length, 0);
    },
  );
  resetUsage();
});

test("/video-intake route, /new controls, and checklist evidence rendering for video frames", async () => {
  const quotaFile = join(tempDir, "quota-video-route.json");
  const seedDir = join(tempDir, "seed");
  const visitDir = join(seedDir, "video-frame-visit");
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  mkdirSync(join(visitDir, "photos"), { recursive: true });
  writeFileSync(join(visitDir, "photos", "meter-cabinet-video-1m24s.jpg"), Buffer.from("fake-jpg"));

  const filledPath = join(visitDir, "filled.json");
  const filled = await fill(visitDir, { offline: true });
  const itemIds = Object.keys(filled.items);
  const firstFilledId = itemIds.find((k) => filled.items[k].evidence.length > 0) || itemIds[0];
  filled.items[firstFilledId].evidence = [{ type: "photo", ref: "meter-cabinet-video-1m24s.jpg" }];
  const secondId = itemIds.find((k) => k !== firstFilledId && filled.items[k].type === "Radio");
  if (secondId) {
    filled.items[secondId].status = "conflict";
    filled.items[secondId].reason = "Sources disagree (photo: Old; transcript: Modern).";
    filled.items[secondId].evidence = [
      { type: "photo", ref: "meter-cabinet-video-1m24s.jpg" },
      { type: "transcript", timeSeconds: 84, quote: "The main meter was replaced last year." },
    ];
  }
  writeFileSync(filledPath, JSON.stringify(filled, null, 2));

  const { server, baseUrl } = await startWebServer();
  try {
    recordedCalls.length = 0;
    pollStates = ["ACTIVE"];
    nextInteractionStatus = 200;
    resetUsage();

    await withEnv(
      {
        JAGRO_OFFLINE: "1",
        JAGRO_DEMO: "",
        JAGRO_BROWSER_STATE: "",
      },
      async () => {
        const res = await fetch(`${baseUrl}/video-intake?filename=walk.mp4`, {
          method: "POST",
          headers: { "content-type": "video/mp4" },
          body: Buffer.from("abc"),
        });
        assert.equal(res.status, 403);
      },
    );

    await withEnv(
      {
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "1",
        JAGRO_BROWSER_STATE: "",
      },
      async () => {
        const res = await fetch(`${baseUrl}/video-intake?filename=walk.mp4`, {
          method: "POST",
          headers: { "content-type": "video/mp4" },
          body: Buffer.from("abc"),
        });
        assert.equal(res.status, 403);
      },
    );

    await withEnv(
      {
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
        JAGRO_BROWSER_STATE: "",
        JAGRO_MODE: "cloud",
        GEMINI_API_KEY: "test-video-key",
        JAGRO_GEMINI_FILES_UPLOAD_URL: `${mockBaseUrl}/upload/v1beta/files`,
        JAGRO_GEMINI_FILES_BASE_URL: `${mockBaseUrl}/v1beta`,
        JAGRO_GEMINI_INTERACTIONS_URL: `${mockBaseUrl}/v1beta/interactions`,
        JAGRO_VIDEO_POLL_MS: "1",
        JAGRO_QUOTA_FILE: quotaFile,
        JAGRO_SEED_DIR: seedDir,
      },
      async () => {
        const emptyRes = await fetch(`${baseUrl}/video-intake?filename=walk.mp4`, {
          method: "POST",
          headers: { "content-type": "video/mp4" },
          body: Buffer.alloc(0),
        });
        assert.equal(emptyRes.status, 400);

        const badRes = await fetch(`${baseUrl}/video-intake?filename=notes.txt`, {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: Buffer.from("not-video"),
        });
        assert.equal(badRes.status, 415);

        const oversizedStatus = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(
            `${baseUrl}/video-intake?filename=huge.mp4`,
            {
              method: "POST",
              headers: {
                "content-type": "video/mp4",
                "content-length": String(MAX_VIDEO_BYTES + 1),
              },
            },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode || 0));
            },
          );
          req.on("error", reject);
          req.write("x");
          req.end();
        });
        assert.equal(oversizedStatus, 413);

        pollStates = ["ACTIVE"];
        const okRes = await fetch(`${baseUrl}/video-intake?filename=walk.mov`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: Buffer.from("fake-mov-data"),
        });
        assert.equal(okRes.status, 200);
        const json = (await okRes.json()) as { transcript: unknown[]; moments: unknown[]; videoSessionId?: string };
        assert.equal(json.transcript.length, 2);
        assert.equal(json.moments.length, 1);
        assert.equal(typeof json.videoSessionId, "string");
        assert.ok(json.videoSessionId && json.videoSessionId.length > 0);

        const badAskJson = await fetch(`${baseUrl}/video-intake/ask`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json",
        });
        assert.equal(badAskJson.status, 400);

        const emptyAskQuery = await fetch(`${baseUrl}/video-intake/ask`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ videoSessionId: json.videoSessionId, query: "   " }),
        });
        assert.equal(emptyAskQuery.status, 400);

        const missingAskSession = await fetch(`${baseUrl}/video-intake/ask`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ videoSessionId: "missing-session", query: "solar roof" }),
        });
        assert.equal(missingAskSession.status, 404);

        const savedPayload = mockInteractionPayload;
        mockInteractionPayload = {
          steps: [
            {
              type: "model_output",
              parts: [
                {
                  type: "text",
                  text: JSON.stringify({
                    matches: [{ timeSeconds: 18, reason: "Solar panels are visible on the south roof." }],
                  }),
                },
              ],
            },
          ],
        };
        try {
          const askRes = await fetch(`${baseUrl}/video-intake/ask`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ videoSessionId: json.videoSessionId, query: "solar roof" }),
          });
          assert.equal(askRes.status, 200);
          const askJson = (await askRes.json()) as { matches: { timeSeconds: number; reason: string }[] };
          assert.equal(askJson.matches.length, 1);
          assert.equal(askJson.matches[0].timeSeconds, 18);
        } finally {
          mockInteractionPayload = savedPayload;
        }

        const delRes = await fetch(`${baseUrl}/video-intake/${encodeURIComponent(json.videoSessionId!)}`, {
          method: "DELETE",
        });
        assert.equal(delRes.status, 200);
        const delJson = (await delRes.json()) as { deleted: boolean };
        assert.equal(delJson.deleted, true);

        const delAgainRes = await fetch(`${baseUrl}/video-intake/${encodeURIComponent(json.videoSessionId!)}`, {
          method: "DELETE",
        });
        assert.equal(delAgainRes.status, 200);
        assert.equal(((await delAgainRes.json()) as { deleted: boolean }).deleted, false);

        pollStates = ["ACTIVE"];
        const okRes2 = await fetch(`${baseUrl}/video-intake?filename=walk2.mp4`, {
          method: "POST",
          headers: { "content-type": "video/mp4" },
          body: Buffer.from("fake-mp4-data-2"),
        });
        assert.equal(okRes2.status, 200);
        const json2 = (await okRes2.json()) as { videoSessionId: string };
        const relRes = await fetch(`${baseUrl}/video-intake/release`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ videoSessionId: json2.videoSessionId }),
        });
        assert.equal(relRes.status, 200);
        assert.equal(((await relRes.json()) as { deleted: boolean }).deleted, true);

        const newHtml = await (await fetch(`${baseUrl}/new`)).text();
        assert.match(newHtml, /id="walkthrough-video"/);
        assert.match(newHtml, /id="walkthrough-player"/);
        assert.match(newHtml, /id="video-finder"/);
        assert.match(newHtml, /id="video-search-input"/);
        assert.match(newHtml, /Find a moment in the video/);
        assert.match(newHtml, /id="video-search-status"/);
        assert.match(newHtml, /id="video-search-results"/);
        assert.match(newHtml, /releaseWalkthroughVideoSession/);
        assert.match(newHtml, /id="add-video-btn"[^>]*>Add a walkthrough video</);
        assert.match(newHtml, /id="video-status"/);
        assert.match(newHtml, /Watching your video/);
        const scriptMatch = newHtml.match(/<script>([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch, "/new must contain an inline script");
        new Function(scriptMatch[1]);

        const checklistHtml = await (await fetch(`${baseUrl}/visits/video-frame-visit?tab=checklist`)).text();
        assert.match(checklistHtml, /From the video at 1:24/);

        const openHtml = await (await fetch(`${baseUrl}/visits/video-frame-visit?tab=open`)).text();
        assert.match(openHtml, /From the video at 1:24/);
      },
    );
  } finally {
    resetUsage();
    server.close();
  }
});

test("validateVideoSearchReply caps at 5 matches and rejects invalid payloads", () => {
  const seven = Array.from({ length: 7 }, (_, i) => ({
    timeSeconds: i * 3,
    reason: `Match ${i} visible in frame.`,
  }));
  const valid = validateVideoSearchReply(JSON.stringify({ matches: seven }));
  assert.equal(valid.length, 5);
  assert.equal(valid[0].timeSeconds, 0);
  assert.equal(valid[4].timeSeconds, 12);

  assert.throws(() => validateVideoSearchReply("[]"), /must be a JSON object/);
  assert.throws(() => validateVideoSearchReply({}), /matches array/);
  assert.throws(() => validateVideoSearchReply({ matches: [{ timeSeconds: -2, reason: "Bad." }] }), /non-negative finite/);
  assert.throws(() => validateVideoSearchReply({ matches: [{ timeSeconds: 1, reason: "  " }] }), /non-empty string/);
});

test("keepRemoteFile retains Gemini file for askWalkthroughVideo, enforces cap, and releaseWalkthroughVideo deletes it", async () => {
  const quotaFile = join(tempDir, "quota-video-search.json");
  recordedCalls.length = 0;
  pollStates = ["ACTIVE"];
  nextInteractionStatus = 200;
  resetUsage();
  const savedPayload = mockInteractionPayload;

  await withEnv(
    {
      JAGRO_MODE: "cloud",
      GEMINI_API_KEY: "test-video-key",
      JAGRO_GEMINI_FILES_UPLOAD_URL: `${mockBaseUrl}/upload/v1beta/files`,
      JAGRO_GEMINI_FILES_BASE_URL: `${mockBaseUrl}/v1beta`,
      JAGRO_GEMINI_INTERACTIONS_URL: `${mockBaseUrl}/v1beta/interactions`,
      JAGRO_VIDEO_POLL_MS: "1",
      JAGRO_QUOTA_FILE: quotaFile,
    },
    async () => {
      const bytes = Buffer.from("fake-mp4-retain");
      const result = await analyzeWalkthroughVideo(bytes, "video/mp4", { keepRemoteFile: true });
      assert.ok(result.videoSessionId, "expected videoSessionId when keepRemoteFile is true");
      assert.equal(
        recordedCalls.some((c) => c.method === "DELETE"),
        false,
        "remote file should not be deleted during keepRemoteFile analysis",
      );
      assert.equal(getUsage().model_calls, 1);

      // askWalkthroughVideo sends Interactions request with VIDEO_SEARCH_SCHEMA and counts 1 call
      recordedCalls.length = 0;
      mockInteractionPayload = {
        steps: [
          {
            type: "model_output",
            parts: [
              {
                type: "text",
                text: JSON.stringify({
                  matches: Array.from({ length: 6 }, (_, i) => ({
                    timeSeconds: i * 4,
                    reason: `Solar roof seen at ${i * 4}s.`,
                  })),
                }),
              },
            ],
          },
        ],
      };

      const matches = await askWalkthroughVideo(result.videoSessionId!, "Show where the solar roof appears");
      assert.equal(matches.length, 5);
      assert.equal(getUsage().model_calls, 2);
      assert.equal(getQuotaStatus().daily_model_calls, 2);
      assert.equal(recordedCalls.length, 1);
      assert.equal(recordedCalls[0].method, "POST");
      assert.equal(recordedCalls[0].url, "/v1beta/interactions");
      assert.equal(recordedCalls[0].headers["api-revision"], "2026-05-20");
      const reqBody = JSON.parse(recordedCalls[0].bodyText) as {
        store: boolean;
        response_format: { schema: unknown };
        input: { type: string; text?: string }[];
      };
      assert.equal(reqBody.store, false);
      assert.deepEqual(reqBody.response_format.schema, VIDEO_SEARCH_SCHEMA);
      assert.match(reqBody.input[1].text || "", /"Show where the solar roof appears"/);

      await assert.rejects(() => askWalkthroughVideo(result.videoSessionId!, "  "), /Search query is required/);
      await assert.rejects(() => askWalkthroughVideo("unknown-id", "roof"), /expired or was not found/);

      // Daily cap blocks askWalkthroughVideo
      const today = new Date().toISOString().slice(0, 10);
      writeFileSync(quotaFile, JSON.stringify({ date: today, model_calls: 300 }));
      await assert.rejects(
        () => askWalkthroughVideo(result.videoSessionId!, "meter"),
        /Daily limit of 300 model calls reached/,
      );

      // releaseWalkthroughVideo deletes remote file and removes session
      recordedCalls.length = 0;
      const released = await releaseWalkthroughVideo(result.videoSessionId!);
      assert.equal(released, true);
      assert.equal(
        recordedCalls.some((c) => c.method === "DELETE" && c.url === "/v1beta/files/video-abc123"),
        true,
      );
      assert.equal(await releaseWalkthroughVideo(result.videoSessionId!), false);
      await assert.rejects(() => askWalkthroughVideo(result.videoSessionId!, "roof"), /expired or was not found/);

      // Error during keepRemoteFile: true still deletes remote file immediately
      recordedCalls.length = 0;
      writeFileSync(quotaFile, JSON.stringify({ date: today, model_calls: 0 }));
      pollStates = ["ACTIVE"];
      nextInteractionStatus = 400;
      await assert.rejects(
        () => analyzeWalkthroughVideo(bytes, "video/mp4", { keepRemoteFile: true }),
        /status 400/,
      );
      assert.equal(
        recordedCalls.some((c) => c.method === "DELETE" && c.url === "/v1beta/files/video-abc123"),
        true,
      );
    },
  );
  mockInteractionPayload = savedPayload;
  nextInteractionStatus = 200;
  resetUsage();
});
