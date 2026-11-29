/**
 * Stand-in HTTP server tests for Gradium text-to-speech.
 * Verifies status checking, request format, response caching, and spoken summaries.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Filled } from "../packages/pipeline/src/types.ts";
import {
  beforeYouLeaveSpeech,
  findCachedSpeech,
  gradiumStatus,
  synthesizeSpeech,
} from "../packages/providers/src/gradium.ts";
import { getUsage } from "../packages/providers/src/index.ts";

type RecordedRequest = {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
};

const recordedRequests: RecordedRequest[] = [];
let tempDir = "";
const dummyWavBytes = Buffer.from("RIFFtestWAVEfmt mock audio data");

const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = { raw };
      }
    }
    recordedRequests.push({
      method: req.method || "",
      url: req.url || "",
      headers: req.headers,
      body,
    });
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(dummyWavBytes);
  });
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  process.env.GRADIUM_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.GRADIUM_API_KEY = "test-gradium-key-12345";
  process.env.GRADIUM_VOICE_ID = "test-voice-id-67890";
  tempDir = mkdtempSync(join(tmpdir(), "gradium-test-"));
});

after(() => {
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
});

test("empty key returns { ok: false }", async () => {
  const savedKey = process.env.GRADIUM_API_KEY;
  try {
    process.env.GRADIUM_API_KEY = "";
    const statusEmpty = gradiumStatus();
    assert.equal(statusEmpty.ok, false);
    if (!statusEmpty.ok) {
      assert.ok(statusEmpty.reason.length > 0);
    }

    process.env.GRADIUM_API_KEY = "   ";
    const statusBlank = gradiumStatus();
    assert.equal(statusBlank.ok, false);

    const emptyCacheDir = join(tempDir, "empty-key-cache");
    await assert.rejects(
      () => synthesizeSpeech("This should fail", emptyCacheDir),
      /GRADIUM_API_KEY/,
    );
  } finally {
    process.env.GRADIUM_API_KEY = savedKey;
  }
});

test("TTS request sends x-api-key and expected JSON body", async () => {
  recordedRequests.length = 0;
  const cacheDir = join(tempDir, "tts-request-cache");
  const text = "Please take a photo of the meter cabinet.";

  const result = await synthesizeSpeech(text, cacheDir);

  assert.equal(recordedRequests.length, 1);
  const req = recordedRequests[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/api/post/speech/tts");
  assert.equal(req.headers["x-api-key"], "test-gradium-key-12345");
  assert.equal(req.headers["content-type"], "application/json");
  assert.deepEqual(req.body, {
    text,
    voice_id: "test-voice-id-67890",
    output_format: "wav",
    only_audio: true,
  });

  assert.equal(result.cached, false);
  assert.equal(result.contentType, "audio/wav");
  assert.deepEqual(result.audio, dummyWavBytes);
});

test("WAV bytes are cached on disk and second call makes 0 HTTP requests", async () => {
  const cacheDir = join(tempDir, "caching-test");
  const text = "Checking caching behavior on disk.";

  recordedRequests.length = 0;
  const first = await synthesizeSpeech(text, cacheDir);
  assert.equal(recordedRequests.length, 1);
  assert.equal(first.cached, false);

  const files = readdirSync(cacheDir).filter((f) => f.endsWith(".wav"));
  assert.equal(files.length, 1);

  const usageBefore = getUsage().cache_hits;
  const second = await synthesizeSpeech(text, cacheDir);
  assert.equal(recordedRequests.length, 1);
  assert.equal(second.cached, true);
  assert.deepEqual(second.audio, dummyWavBytes);
  assert.equal(getUsage().cache_hits, usageBefore + 1);
});

test("findCachedSpeech returns .wav bytes at 0 HTTP requests when GRADIUM_API_KEY is unset", () => {
  const savedKey = process.env.GRADIUM_API_KEY;
  try {
    process.env.GRADIUM_API_KEY = "";
    recordedRequests.length = 0;

    const text = "Checking cached speech replay without network.";
    const voiceId = "test-voice-id-67890";
    const model = "default";
    const hash = createHash("sha256").update(text).update(voiceId).update(model).digest("hex");

    const customCacheDir = join(tempDir, "direct-cache-test");
    mkdirSync(customCacheDir, { recursive: true });
    const wavFile = join(customCacheDir, `${hash}.wav`);
    writeFileSync(wavFile, dummyWavBytes);

    const hit = findCachedSpeech(text, voiceId, customCacheDir);
    assert.ok(hit !== null);
    assert.deepEqual(hit, dummyWavBytes);
    assert.equal(recordedRequests.length, 0);

    const miss = findCachedSpeech("Text that does not exist in cache anywhere.", voiceId, customCacheDir);
    assert.equal(miss, null);
    assert.equal(recordedRequests.length, 0);
  } finally {
    process.env.GRADIUM_API_KEY = savedKey;
  }
});

test("beforeYouLeaveSpeech covers open vs complete visits cleanly", () => {
  const completeVisit: Filled = {
    visit: "v-complete",
    checklist: "pv",
    items: {
      roof: { title: "Roof photos", type: "Image", status: "filled", value: "roof.jpg", evidence: [] },
      tiles: { title: "Roof tile type", type: "Radio", status: "filled", value: "Pantile", evidence: [] },
      sign: { title: "Signature", type: "Signature", status: "missing", value: null, evidence: [] },
      notes: { title: "Notes", type: "Freetext", status: "missing", value: null, evidence: [] },
    },
    order: ["roof", "tiles", "sign", "notes"],
    flags: [],
    overrides: {},
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  const completeText = beforeYouLeaveSpeech(completeVisit);
  assert.equal(completeText, "Nothing is left open. This visit is ready to plan.");

  // If a high flag has been marked seen, it is no longer remaining and visit is ready to plan
  const completeWithSeenFlag: Filled = {
    ...completeVisit,
    flags: [
      {
        level: "high",
        topic: "asbestos",
        text: "The roof looks like corrugated fibre cement, which may contain asbestos",
        evidence: [],
        rule: "asbestos-roof",
      },
    ],
    seenFlags: ["asbestos-roof"],
  };
  const seenFlagText = beforeYouLeaveSpeech(completeWithSeenFlag);
  assert.equal(seenFlagText, "Nothing is left open. This visit is ready to plan.");

  const openVisit: Filled = {
    visit: "v-open",
    checklist: "pv",
    items: {
      meter_photo: {
        title: "Meter cabinet photos",
        type: "Image",
        status: "missing",
        reason: "Need clear photo of meter board",
        value: null,
        evidence: [],
      },
      scaffolding: {
        title: "Can scaffolding be put up?",
        type: "Radio",
        status: "missing",
        value: null,
        evidence: [],
      },
      roof_type: {
        title: "Roof tile type",
        type: "Radio",
        status: "conflict",
        value: "Pantile",
        evidence: [],
      },
      main_fuse: {
        title: "Main fuse",
        type: "Radio",
        status: "needs human",
        value: null,
        evidence: [],
      },
      listed_building: {
        title: "Is the building listed (heritage protection)?",
        type: "Radio",
        status: "missing",
        value: null,
        evidence: [],
      },
      sign: {
        title: "Signature",
        type: "Signature",
        status: "missing",
        value: null,
        evidence: [],
      },
    },
    order: ["meter_photo", "scaffolding", "roof_type", "main_fuse", "listed_building", "sign"],
    flags: [
      {
        level: "high",
        topic: "meter-cabinet",
        text: "Old meter cabinet with screw fuses",
        evidence: [],
        rule: "meter-cabinet",
      },
    ],
    overrides: {},
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  const openText = beforeYouLeaveSpeech(openVisit);
  assert.notEqual(openText, "Nothing is left open. This visit is ready to plan.");
  // Starts with open count (5 open items + 1 high flag = 6 things)
  assert.match(openText, /^\d+ things are still open before you leave\./);
  assert.ok(openText.startsWith("6 things are still open before you leave."));
  // Includes high flags
  assert.ok(openText.includes("High flag: Old meter cabinet with screw fuses."));
  assert.ok(openText.includes("Photo: take Meter cabinet photos. Need clear photo of meter board."));
  assert.ok(openText.includes("Ask: Can scaffolding be put up?"));
  assert.ok(openText.includes("Check Roof tile type: the sources disagree."));
  assert.ok(openText.includes("Check Main fuse: the reading is unsure."));
  assert.ok(openText.includes("Ask: Is the building listed (heritage protection)?"));
  // High flag/safety and conflict items come before administrative items
  const meterPhotoIndex = openText.indexOf("Photo: take Meter cabinet photos.");
  const conflictIndex = openText.indexOf("Check Roof tile type: the sources disagree.");
  const adminIndex = openText.indexOf("Ask: Is the building listed (heritage protection)?");
  assert.ok(meterPhotoIndex !== -1 && conflictIndex !== -1 && adminIndex !== -1);
  assert.ok(meterPhotoIndex < adminIndex, "High/safety item must be placed before administrative item");
  assert.ok(conflictIndex < adminIndex, "Conflict item must be placed before administrative item");
  // Closes with top priority item label
  assert.ok(openText.endsWith("Start with this: Meter cabinet photos."));
});
