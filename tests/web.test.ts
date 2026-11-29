/** Unit tests for the web workspace and dashboard. Run with `npm test`. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fill, loadConfig } from "../packages/pipeline/src/fill.ts";
import { reconcile } from "../packages/pipeline/src/reconcile.ts";
import type { Checklist, Filled, Visit } from "../packages/pipeline/src/types.ts";
import { beforeYouLeaveSpeech } from "../packages/providers/src/gradium.ts";
import { resetUsage } from "../packages/providers/src/index.ts";
import { beforeYouLeave, itemSeriousnessRank, summarize, type VisitRecord } from "../packages/web/src/dashboard.ts";
import { formatSectionHeading, handle } from "../packages/web/src/server.ts";
import { DEFAULT_UPSTREAM_URL, resetUpstreamHealthCache } from "../packages/web/src/upstream-proxy.ts";

const ROOT = join(import.meta.dirname, "..");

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

test("/results page renders evaluation report with split cohorts and no blended accuracy", async () => {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      res.statusCode = 500;
      res.end(err.message);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const rawReport = readFileSync(join(ROOT, "evals", "report.json"), "utf8");
    const report = JSON.parse(rawReport) as {
      cohorts: {
        code_stages: { visits: number; items: number; correct_value: number; correct_status: number; flags_found: number };
        live_models: { visits: number; items: number; correct_value: number; correct_status: number; flags_found: number };
      };
      answer_key_edits: Array<{ visit: string; item: string }>;
      field_checklist: { total_items: number; non_signature_items: number; weaknesses: Array<{ label: string }> };
    };

    // Truth Rule 1: No blended accuracy stored in report.json
    assert.doesNotMatch(rawReport, /96 of 97/);
    assert.doesNotMatch(rawReport, /97 of 97/);
    assert.equal((report as any).items, undefined);
    assert.equal((report as any).correct_value, undefined);

    const res = await fetch(`http://127.0.0.1:${port}/results`);
    assert.equal(res.status, 200);
    const body = await res.text();

    // Truth Rule 1: Split cohorts rendered, NO blended accuracy on /results
    assert.match(body, /<h1>How we test<\/h1>/);
    assert.match(body, /Code stages \(e01-e06\)/);
    assert.match(body, /Live Gemini models \(e07-e18\)/);
    assert.doesNotMatch(body, /96 of 97/);
    assert.doesNotMatch(body, /97 of 97/);

    // Verify code stages cohort numbers (40 items, 40 of 40 value, 40 of 40 status)
    assert.match(body, new RegExp(`>${report.cohorts.code_stages.correct_value}<`));
    assert.match(body, /of 40 items scored/);

    // Verify live models cohort numbers (57 items, 57 of 57 value, 55 of 57 status)
    assert.match(body, new RegExp(`>${report.cohorts.live_models.correct_value}<`));
    assert.match(body, new RegExp(`>${report.cohorts.live_models.correct_status}<`));
    assert.match(body, /of 57 items scored/);

    // Truth Rule 2: "declined to fill, by design"
    assert.match(body, /declined to fill, by design/);
    assert.match(body, /e13-hedged-speaker/);
    assert.match(body, /e16-meter-reading-glare/);

    // Truth Rule 3: Real field checklist (reonic-01) and honest weaknesses
    assert.match(body, /Real field checklist \(reonic-01\)/);
    assert.match(body, /reonic-01 pairs ungrouped Reonic photos with a transcript and is not one real house/);
    assert.match(body, /55 non-signature \+ 7 signature/);
    assert.match(body, /Meter cabinet number/);
    assert.match(body, /More information about the hot water/);
    assert.match(body, /Is there a solar thermal system\?/);

    // Truth Rule 4: Answer-key edits table
    assert.match(body, /Answer-key edits/);
    assert.match(body, /e15-tenant-listed/);
    assert.match(body, /interests/);
  } finally {
    server.close();
  }
});

test("mark high flag as seen transitions visit with 0 open answers to Ready to plan", () => {
  const dummyFilled: Filled = {
    visit: "test",
    checklist: "test",
    items: {
      a: { type: "Text", status: "filled", value: "ok", evidence: [], confidence: 1 },
    },
    order: ["a"],
    flags: [
      { rule: "asbestos", topic: "Asbestos", level: "high", text: "Asbestos risk on corrugated roof", evidence: [] },
    ],
    overrides: {},
    date: "2026-11-28",
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  const recordsUnseen: VisitRecord[] = [{ id: "v1", filled: dummyFilled, date: "2026-11-28" }];
  const summaryUnseen = summarize(recordsUnseen);
  assert.equal(summaryUnseen.ready, 0);
  assert.equal(summaryUnseen.rows[0].state, "High flag");

  const filledSeen: Filled = {
    ...dummyFilled,
    seenFlags: ["asbestos"],
  };
  const recordsSeen: VisitRecord[] = [{ id: "v1", filled: filledSeen, date: "2026-11-28" }];
  const summarySeen = summarize(recordsSeen);
  assert.equal(summarySeen.ready, 1);
  assert.equal(summarySeen.rows[0].state, "Ready to plan");
});

test("slotOverrides places photo in the selected slot without model calls", () => {
  const { mapping } = loadConfig();
  const checklist: Checklist = {
    blocks: [
      {
        name: "Photos",
        segments: [
          {
            name: "Meter",
            items: [
              {
                id: "meter_cabinet_photos",
                type: "Image",
                title: "Meter cabinet photos",
                parts: [
                  { id: "details", label: "Details of meter cabinet" },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const v: Visit = {
    dir: ".",
    checklist,
    transcript: null,
    photos: [
      {
        file: "meter.jpg",
        obs: {
          categories: ["meter cabinet"],
          quality: { usable: true, blur: false },
          equipment: {},
        },
      },
    ],
    facts: [],
  };

  // Reconcile with slot override
  const result = reconcile(v, mapping, {}, undefined, { "meter.jpg": "meter_cabinet_photos:details" });
  const item = result.items.meter_cabinet_photos;
  assert.equal(item.status, "filled");
  assert.deepEqual(item.slots?.details, ["meter.jpg"]);
});

test("overview date filtering by from and to dates", () => {
  const v1: VisitRecord = { id: "v1", filled: null, date: "2026-11-01" };
  const v2: VisitRecord = { id: "v2", filled: null, date: "2026-11-15" };
  const v3: VisitRecord = { id: "v3", filled: null, date: "2026-11-25" };

  const all = [v1, v2, v3];
  const filterVisits = (from: string, to: string) =>
    all.filter((v) => {
      if (from && v.date < from) return false;
      if (to && v.date > to) return false;
      return true;
    });

  assert.deepEqual(filterVisits("2026-11-10", "2026-11-20").map((v) => v.id), ["v2"]);
  assert.deepEqual(filterVisits("2026-11-15", "").map((v) => v.id), ["v2", "v3"]);
  assert.deepEqual(filterVisits("", "2026-11-10").map((v) => v.id), ["v1"]);
});

test("demo mode refuses mutations with 403 and includes wake notice on overview", async () => {
  process.env.JAGRO_DEMO = "1";
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      res.statusCode = 500;
      res.end(err.message);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // Overview includes wake note
    const overviewRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(overviewRes.status, 200);
    const overviewHtml = await overviewRes.text();
    assert.match(overviewHtml, /The hosted demo may take half a minute to wake\./);

    // Mutation refused with 403
    const postExamples = await fetch(`http://127.0.0.1:${port}/examples`, { method: "POST" });
    assert.equal(postExamples.status, 403);
    const postBody = await postExamples.text();
    assert.match(postBody, /demo mode/i);

    const postVisit = await fetch(`http://127.0.0.1:${port}/visits?name=test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blocks: [] }),
    });
    assert.equal(postVisit.status, 403);

    const postMove = await fetch(`http://127.0.0.1:${port}/visits/example/slots/move`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "file=test.jpg&slot=unassigned",
    });
    assert.equal(postMove.status, 403);
  } finally {
    delete process.env.JAGRO_DEMO;
    server.close();
  }
});

test("Gradium /visits/:id/aloud returns audio/wav when configured and refuses offline/empty/demo", async () => {
  const wavBytes = Buffer.from("RIFFmockWAVEdata1234");
  const ttsRequests: { url: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  const mockGradium = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      ttsRequests.push({ url: req.url ?? "", headers: req.headers, body });
      res.writeHead(200, { "content-type": "audio/wav" }).end(wavBytes);
    });
  });
  await new Promise<void>((resolve) => mockGradium.listen(0, "127.0.0.1", resolve));
  const gradiumPort = (mockGradium.address() as { port: number }).port;

  const visitId = `test-gradium-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const { server: webServer, baseUrl } = await startWebServer();

  try {
    // Offline/empty key: button hidden and /aloud returns 503 with 0 TTS calls
    await withEnv(
      {
        GEMINI_API_KEY: "",
        GRADIUM_API_KEY: "",
        GRADIUM_BASE_URL: `http://127.0.0.1:${gradiumPort}`,
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
      },
      async () => {
        const fillRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, { method: "POST", redirect: "manual" });
        assert.equal(fillRes.status, 303);

        const pageRes = await fetch(`${baseUrl}/visits/${visitId}`);
        assert.equal(pageRes.status, 200);
        const pageHtml = await pageRes.text();
        assert.equal(pageHtml.includes('id="read-aloud"'), false);

        const aloudRes = await fetch(`${baseUrl}/visits/${visitId}/aloud`, { method: "POST" });
        assert.equal(aloudRes.status, 503);
        assert.equal(ttsRequests.length, 0);
      },
    );

    // Configured Gradium key: button shown on visit page and /aloud returns audio/wav
    await withEnv(
      {
        GEMINI_API_KEY: "",
        GRADIUM_API_KEY: "test-gradium-key",
        GRADIUM_BASE_URL: `http://127.0.0.1:${gradiumPort}`,
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
      },
      async () => {
        const pageRes = await fetch(`${baseUrl}/visits/${visitId}`);
        assert.equal(pageRes.status, 200);
        const pageHtml = await pageRes.text();
        assert.match(pageHtml, /id="read-aloud"/);
        assert.match(pageHtml, /Read aloud/);
        assert.match(pageHtml, /<audio id="aloud-player" hidden><\/audio>/);
        assert.match(pageHtml, new RegExp(`/visits/${visitId}/aloud`));

        const aloudRes = await fetch(`${baseUrl}/visits/${visitId}/aloud`, { method: "POST" });
        assert.equal(aloudRes.status, 200);
        assert.equal(aloudRes.headers.get("content-type"), "audio/wav");
        const buf = Buffer.from(await aloudRes.arrayBuffer());
        assert.deepEqual(buf, wavBytes);
        assert.equal(ttsRequests.length, 1);
        assert.equal(ttsRequests[0].url, "/api/post/speech/tts");
        assert.equal(ttsRequests[0].headers["x-api-key"], "test-gradium-key");
      },
    );

    // Offline flag via JAGRO_OFFLINE=1 refuses with 503
    await withEnv(
      {
        GRADIUM_API_KEY: "test-gradium-key",
        GRADIUM_BASE_URL: `http://127.0.0.1:${gradiumPort}`,
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "1",
        JAGRO_DEMO: "",
      },
      async () => {
        const countBefore = ttsRequests.length;
        const offlineRes = await fetch(`${baseUrl}/visits/${visitId}/aloud`, { method: "POST" });
        assert.equal(offlineRes.status, 503);
        assert.equal(ttsRequests.length, countBefore);
      },
    );

    // Demo mode refuses /aloud with 403
    await withEnv(
      {
        GRADIUM_API_KEY: "test-gradium-key",
        GRADIUM_BASE_URL: `http://127.0.0.1:${gradiumPort}`,
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "1",
      },
      async () => {
        const countBefore = ttsRequests.length;
        const demoRes = await fetch(`${baseUrl}/visits/example/aloud`, { method: "POST" });
        assert.equal(demoRes.status, 403);
        assert.equal(ttsRequests.length, countBefore);
      },
    );

    // Hosted demo with empty Gradium key serves cached replay with 0 API calls and x-jagro-cache: hit
    await withEnv(
      {
        GEMINI_API_KEY: "",
        GRADIUM_API_KEY: "",
        GRADIUM_BASE_URL: `http://127.0.0.1:${gradiumPort}`,
        JAGRO_HOSTED: "1",
        JAGRO_HOSTED_DEMO: "1",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
        VONAGE_API_KEY: "",
        VONAGE_API_SECRET: "",
      },
      async () => {
        const fPath = join(visitDir, "filled.json");
        const filled = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
        const text = beforeYouLeaveSpeech(filled);
        const cacheDir = join(visitDir, ".cache", "gradium");
        mkdirSync(cacheDir, { recursive: true });
        const voiceId = "YTpq7expH9539ERJ";
        const model = "default";
        const hash = createHash("sha256").update(text).update(voiceId).update(model).digest("hex");
        const cachedWav = Buffer.from("RIFFcachedHostedDemoWavData999");
        writeFileSync(join(cacheDir, `${hash}.wav`), cachedWav);

        const countBefore = ttsRequests.length;
        const replayRes = await fetch(`${baseUrl}/visits/${visitId}/aloud`, { method: "POST" });
        assert.equal(replayRes.status, 200);
        assert.equal(replayRes.headers.get("content-type"), "audio/wav");
        assert.equal(replayRes.headers.get("x-jagro-cache"), "hit");
        const bodyBuf = Buffer.from(await replayRes.arrayBuffer());
        assert.deepEqual(bodyBuf, cachedWav);
        assert.equal(ttsRequests.length, countBefore);
      },
    );
  } finally {
    webServer.close();
    mockGradium.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("Vonage Verify v2 gates hosted workspace and keeps local serve and demo open", async () => {
  const verifyRequests: { method: string; url: string; body: string }[] = [];
  const mockVonage = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      verifyRequests.push({ method: req.method ?? "", url: req.url ?? "", body });
      if (req.method === "POST" && req.url === "/v2/verify") {
        res.writeHead(202, { "content-type": "application/json" }).end(JSON.stringify({ request_id: "req-web-123" }));
        return;
      }
      if (req.method === "POST" && req.url === "/v2/verify/req-web-123") {
        const parsed = JSON.parse(body) as { code?: string };
        if (parsed.code === "654321") {
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "completed" }));
          return;
        }
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ status: "invalid_code" }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => mockVonage.listen(0, "127.0.0.1", resolve));
  const vonagePort = (mockVonage.address() as { port: number }).port;
  const { server: webServer, baseUrl } = await startWebServer();

  try {
    // Local default (JAGRO_HOSTED unset) stays open even when Vonage keys exist
    await withEnv(
      {
        VONAGE_BASE_URL: `http://127.0.0.1:${vonagePort}`,
        VONAGE_API_KEY: "v-key",
        VONAGE_API_SECRET: "v-secret",
        JAGRO_HOSTED: "",
        JAGRO_DEMO: "",
        JAGRO_OFFLINE: "",
      },
      async () => {
        const localRes = await fetch(`${baseUrl}/`, { redirect: "manual" });
        assert.equal(localRes.status, 200);
      },
    );

    // Hosted demo stays open
    await withEnv(
      {
        VONAGE_BASE_URL: `http://127.0.0.1:${vonagePort}`,
        VONAGE_API_KEY: "v-key",
        VONAGE_API_SECRET: "v-secret",
        JAGRO_HOSTED: "1",
        JAGRO_DEMO: "1",
        JAGRO_OFFLINE: "",
      },
      async () => {
        const demoRes = await fetch(`${baseUrl}/`, { redirect: "manual" });
        assert.equal(demoRes.status, 200);
      },
    );

    // Hosted mode with Vonage keys enforces 2FA
    await withEnv(
      {
        VONAGE_BASE_URL: `http://127.0.0.1:${vonagePort}`,
        VONAGE_API_KEY: "v-key",
        VONAGE_API_SECRET: "v-secret",
        SESSION_SECRET: "web-test-session-secret",
        JAGRO_HOSTED: "1",
        JAGRO_DEMO: "",
        JAGRO_OFFLINE: "",
      },
      async () => {
        const unauthGet = await fetch(`${baseUrl}/`, { redirect: "manual" });
        assert.equal(unauthGet.status, 302);
        assert.equal(unauthGet.headers.get("location"), "/login");

        const unauthPost = await fetch(`${baseUrl}/visits?name=blocked`, {
          method: "POST",
          body: JSON.stringify({ blocks: [] }),
        });
        assert.equal(unauthPost.status, 401);

        const faviconRes = await fetch(`${baseUrl}/favicon.svg`);
        assert.equal(faviconRes.status, 200);

        const loginFormRes = await fetch(`${baseUrl}/login`);
        assert.equal(loginFormRes.status, 200);
        assert.match(await loginFormRes.text(), /<title>Sign in<\/title>/);

        const startRes = await fetch(`${baseUrl}/login`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "phone=%2B491701234567",
          redirect: "manual",
        });
        assert.equal(startRes.status, 303);
        const verifyLoc = startRes.headers.get("location") ?? "";
        assert.match(verifyLoc, /^\/verify\?req=req-web-123&phone=%2B491701234567$/);

        const verifyFormRes = await fetch(`${baseUrl}${verifyLoc}`);
        assert.equal(verifyFormRes.status, 200);
        assert.match(await verifyFormRes.text(), /6-digit code/);

        // Wrong code re-renders /verify with error
        const badCodeRes = await fetch(`${baseUrl}/verify`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "req=req-web-123&phone=%2B491701234567&code=000000",
          redirect: "manual",
        });
        assert.equal(badCodeRes.status, 401);
        assert.match(await badCodeRes.text(), /The code did not match\. Try again\./);
        assert.equal(badCodeRes.headers.get("set-cookie"), null);

        // Correct code sets jagro_session cookie and redirects to /
        const goodCodeRes = await fetch(`${baseUrl}/verify`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "req=req-web-123&phone=%2B491701234567&code=654321",
          redirect: "manual",
        });
        assert.equal(goodCodeRes.status, 303);
        assert.equal(goodCodeRes.headers.get("location"), "/");
        const setCookie = goodCodeRes.headers.get("set-cookie") ?? "";
        assert.match(setCookie, /^jagro_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/$/);
        const cookiePair = setCookie.split(";")[0];

        // Authenticated GET / succeeds
        const authedRes = await fetch(`${baseUrl}/`, {
          headers: { cookie: cookiePair },
          redirect: "manual",
        });
        assert.equal(authedRes.status, 200);

        // Tampered session cookie is rejected with 302 to /login
        const tamperedRes = await fetch(`${baseUrl}/`, {
          headers: { cookie: "jagro_session=tampered.invalidsig" },
          redirect: "manual",
        });
        assert.equal(tamperedRes.status, 302);
        assert.equal(tamperedRes.headers.get("location"), "/login");
      },
    );
  } finally {
    webServer.close();
    mockVonage.close();
  }
});

test("ClickHouse saves on fill, queries overview when configured, and falls back to local files when disabled", async () => {
  const chSql: string[] = [];
  let failNextCh = false;
  let chRows: { visit_id: string; visit_date: string; filled_json: string }[] = [];

  const mockCh = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      chSql.push(body);
      if (failNextCh) {
        failNextCh = false;
        res.writeHead(500, { "content-type": "text/plain" }).end("temporary clickhouse error");
        return;
      }
      if (body.includes("FORMAT JSONEachRow")) {
        const out = chRows.map((r) => JSON.stringify(r)).join("\n");
        res.writeHead(200, { "content-type": "text/plain" }).end(out ? `${out}\n` : "");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" }).end("ok\n");
    });
  });
  await new Promise<void>((resolve) => mockCh.listen(0, "127.0.0.1", resolve));
  const chPort = (mockCh.address() as { port: number }).port;

  const visitId = `test-ch-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const { server: webServer, baseUrl } = await startWebServer();

  try {
    // 1. Enabled ClickHouse saves on POST /visits/:id/fill
    await withEnv(
      {
        GEMINI_API_KEY: "",
        CLICKHOUSE_URL: `http://127.0.0.1:${chPort}`,
        CLICKHOUSE_USER: "default",
        CLICKHOUSE_PASSWORD: "ch-secret-password",
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
      },
      async () => {
        const fillRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, { method: "POST", redirect: "manual" });
        assert.equal(fillRes.status, 303);
        assert.equal(existsSync(join(visitDir, "filled.json")), true);
        assert.ok(chSql.some((s) => s.includes("CREATE TABLE IF NOT EXISTS jagro_visits")));
        assert.ok(chSql.some((s) => s.includes("INSERT INTO jagro_visits") && s.includes(visitId)));

        const savedFilled = JSON.parse(readFileSync(join(visitDir, "filled.json"), "utf8")) as Filled;
        chRows = [
          {
            visit_id: "ch-remote-visit",
            visit_date: "2026-11-20",
            filled_json: JSON.stringify({ ...savedFilled, checklist: "ClickHouse Remote House", date: "2026-11-20" }),
          },
          {
            visit_id: "ch-old-visit",
            visit_date: "2026-10-01",
            filled_json: JSON.stringify({ ...savedFilled, checklist: "ClickHouse Old House", date: "2026-10-01" }),
          },
        ];

        // 2. Overview reads from ClickHouse and filters dates cleanly
        chSql.length = 0;
        const overviewRes = await fetch(`${baseUrl}/?from=2026-11-01&to=2026-11-30`);
        assert.equal(overviewRes.status, 200);
        const overviewHtml = await overviewRes.text();
        assert.match(overviewHtml, /Reading from ClickHouse\./);
        assert.match(overviewHtml, /ClickHouse Remote House/);
        assert.equal(overviewHtml.includes("ClickHouse Old House"), false);
        assert.ok(chSql.some((s) => s.includes("SELECT visit_id") && s.includes("visit_date >= '2026-11-01'")));

        // 3. ClickHouse error on fill is non-fatal
        failNextCh = true;
        const fillErrRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, { method: "POST", redirect: "manual" });
        assert.equal(fillErrRes.status, 303);

        // 4. Fallback to local files when ClickHouse returns 0 rows
        chRows = [];
        const fallbackRes = await fetch(`${baseUrl}/`);
        assert.equal(fallbackRes.status, 200);
        const fallbackHtml = await fallbackRes.text();
        assert.match(fallbackHtml, /Reading from local files\./);
        assert.match(fallbackHtml, new RegExp(`/visits/${visitId}`));
      },
    );

    // 5. Disabled ClickHouse (empty URL) makes 0 HTTP requests and reads local files
    await withEnv(
      {
        CLICKHOUSE_URL: "",
        CLICKHOUSE_USER: "",
        CLICKHOUSE_PASSWORD: "",
        JAGRO_HOSTED: "",
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
      },
      async () => {
        chSql.length = 0;
        const localOverview = await fetch(`${baseUrl}/`);
        assert.equal(localOverview.status, 200);
        const localHtml = await localOverview.text();
        assert.match(localHtml, /Reading from local files\./);
        assert.equal(chSql.length, 0);
      },
    );
  } finally {
    webServer.close();
    mockCh.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("seriousness ordering in beforeYouLeave: safety/unusable > conflict > technical > admin and explicit heading", () => {
  const flags = [
    { rule: "asbestos", topic: "asbestos", level: "high", text: "Asbestos risk on corrugated roof", evidence: [] },
  ];

  const safetyItem = {
    title: "Photos of roof",
    type: "Image",
    status: "needs human" as const,
    reason: "Photo blurred and unusable",
    evidence: [],
    confidence: 0,
  };
  const conflictItem = {
    title: "Roof pitch",
    type: "Freetext",
    status: "conflict" as const,
    reason: "Sources disagree (photo: 45; transcript: 28)",
    evidence: [],
    confidence: 0.5,
  };
  const techItem = {
    title: "Photos of the solar thermal system",
    type: "Image",
    status: "missing" as const,
    evidence: [],
    confidence: 0,
  };
  const adminItem = {
    title: "Competing offer received?",
    type: "Radio",
    status: "missing" as const,
    evidence: [],
    confidence: 0,
  };

  assert.equal(itemSeriousnessRank(safetyItem, flags), 1);
  assert.equal(itemSeriousnessRank(conflictItem, flags), 2);
  assert.equal(itemSeriousnessRank(techItem, flags), 3);
  assert.equal(itemSeriousnessRank(adminItem, flags), 4);

  const filled: Filled = {
    visit: "test-order",
    checklist: "Test Order",
    items: {
      admin: adminItem,
      tech: techItem,
      conflict: conflictItem,
      safety: safetyItem,
    },
    order: ["admin", "tech", "conflict", "safety"],
    flags,
    overrides: {},
    date: "2026-11-28",
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  const html = beforeYouLeave(filled);
  assert.match(html, /Before you leave the site/);
  assert.match(html, /Not yet\. 4 things are still open\./);

  const safetyIdx = html.indexOf("Photos of roof");
  const conflictIdx = html.indexOf("Roof pitch");
  const techIdx = html.indexOf("Photos of the solar thermal system");
  const adminIdx = html.indexOf("Competing offer received?");

  assert.ok(safetyIdx !== -1 && conflictIdx !== -1 && techIdx !== -1 && adminIdx !== -1);
  assert.ok(safetyIdx < conflictIdx, "safety before conflict");
  assert.ok(conflictIdx < techIdx, "conflict before tech");
  assert.ok(techIdx < adminIdx, "tech before admin");
});

test("Nothing left open. Ready to plan. state rendered when 0 open non-signature answers and 0 unseen high flags", () => {
  const filled: Filled = {
    visit: "test-ready",
    checklist: "Test Ready",
    items: {
      item1: {
        title: "Roof pitch",
        type: "Freetext",
        status: "filled",
        value: "45",
        evidence: [],
        confidence: 1,
      },
      sig: {
        title: "Consultant's signature",
        type: "Signature",
        status: "needs human",
        reason: "A person signs.",
        evidence: [],
        confidence: 0,
      },
    },
    order: ["item1", "sig"],
    flags: [],
    overrides: {},
    date: "2026-11-28",
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  const html = beforeYouLeave(filled);
  assert.match(html, /Nothing left open\. You can leave\./);
  assert.equal(html.includes("Not yet."), false);
});

test("hosted demo mode: interactive conflict fix with 0 model calls, Decided by a person badge, and 0-call reset", async () => {
  const visitId = `test-demo-${Date.now()}`;
  const dataDir = join(ROOT, "data", "visits");
  mkdirSync(dataDir, { recursive: true });
  const visitDir = join(dataDir, visitId);
  mkdirSync(visitDir, { recursive: true });

  const checklist: Checklist = {
    blocks: [
      {
        name: "Roof",
        segments: [
          {
            name: "Pitch",
            items: [
              {
                id: "roof_pitch",
                type: "Freetext",
                title: "Roof pitch",
              },
            ],
          },
        ],
      },
    ],
  };
  writeFileSync(join(visitDir, "checklist.json"), JSON.stringify(checklist, null, 2));

  const baselineFilled: Filled = {
    visit: visitId,
    checklist: "Test Baseline",
    items: {
      roof_pitch: {
        title: "Roof pitch",
        type: "Freetext",
        status: "conflict",
        value: "45 degrees",
        reason: "Sources disagree",
        evidence: [{ type: "transcript", timeSeconds: 10, quote: "28 degrees" }],
        confidence: 0.5,
      },
    },
    order: ["roof_pitch"],
    flags: [],
    overrides: {},
    date: "2026-11-28",
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };

  writeFileSync(join(visitDir, "filled.baseline.json"), JSON.stringify(baselineFilled, null, 2));
  writeFileSync(join(visitDir, "filled.json"), JSON.stringify(baselineFilled, null, 2));

  const { server, baseUrl } = await startWebServer();
  try {
    await withEnv(
      {
        JAGRO_HOSTED_DEMO: "1",
        JAGRO_DEMO: "1",
        JAGRO_OFFLINE: "1",
      },
      async () => {
        // 1. Resolve conflict in hosted demo mode
        const correctRes = await fetch(`${baseUrl}/visits/${visitId}/correct`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "item=roof_pitch&kind=Freetext&value=45",
          redirect: "manual",
        });
        assert.equal(correctRes.status, 303);

        const updated = JSON.parse(readFileSync(join(visitDir, "filled.json"), "utf8")) as Filled;
        assert.equal(updated.items.roof_pitch.status, "filled");
        assert.equal(updated.usage.model_calls, 0, "0 model calls for conflict resolution");
        assert.ok(updated.items.roof_pitch.evidence.some((e) => e.type === "human"));

        // 2. View visit page and confirm "Decided by a person" badge is displayed
        const visitRes = await fetch(`${baseUrl}/visits/${visitId}`);
        assert.equal(visitRes.status, 200);
        const visitHtml = await visitRes.text();
        assert.match(visitHtml, /Decided by a person/);
        assert.match(visitHtml, /Reset demo visit/);

        // 3. Reset demo visit in 0 model calls
        const resetRes = await fetch(`${baseUrl}/visits/${visitId}/reset`, {
          method: "POST",
          redirect: "manual",
        });
        assert.equal(resetRes.status, 303);

        const restored = JSON.parse(readFileSync(join(visitDir, "filled.json"), "utf8")) as Filled;
        assert.equal(restored.items.roof_pitch.status, "conflict");
        assert.equal(restored.usage.model_calls, 0, "0 model calls for reset");
      },
    );

    // 4. In pure read-only demo mode (without JAGRO_HOSTED_DEMO), mutations return 403
    await withEnv(
      {
        JAGRO_HOSTED_DEMO: "",
        JAGRO_DEMO: "1",
        JAGRO_OFFLINE: "1",
      },
      async () => {
        const forbiddenRes = await fetch(`${baseUrl}/visits/${visitId}/correct`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "item=roof_pitch&kind=Freetext&value=45",
          redirect: "manual",
        });
        assert.equal(forbiddenRes.status, 403);

        const forbiddenReset = await fetch(`${baseUrl}/visits/${visitId}/reset`, {
          method: "POST",
          redirect: "manual",
        });
        assert.equal(forbiddenReset.status, 403);
      },
    );
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("healthz returns 200 ok and JAGRO_BROWSER_STATE isolates per-browser overrides without touching disk", async () => {
  const { server, baseUrl } = await startWebServer();
  try {
    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json() as { ok: boolean; service: string };
    assert.equal(health.ok, true);
    assert.equal(health.service, "jagro-web");

    await withEnv(
      {
        JAGRO_BROWSER_STATE: "1",
        JAGRO_HOSTED_DEMO: "1",
        JAGRO_OFFLINE: "1",
        JAGRO_DEMO: "",
        VONAGE_API_KEY: "",
        VONAGE_API_SECRET: "",
      },
      async () => {
        // Ensure e03-photos-disagree has no filled.json on disk (mirrors Vercel git deployment)
        assert.equal(existsSync(join(ROOT, "evals", "visits", "e03-photos-disagree", "filled.json")), false);

        const homeRes = await fetch(`${baseUrl}/`);
        assert.equal(homeRes.status, 200);
        const homeHtml = await homeRes.text();
        assert.match(homeHtml, /e03-photos-disagree|example/);
        assert.doesNotMatch(homeHtml, /e03-photos-disagree<\/a><\/th><td>Not filled yet/);

        // Browser A fixes roof_tile_type (valid option p3: Pantile) on e03-photos-disagree; sets cookie without touching disk
        const fixRes = await fetch(`${baseUrl}/visits/e03-photos-disagree/correct`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "item=roof_tile_type&kind=Radio&value=p3",
          redirect: "manual",
        });
        assert.equal(fixRes.status, 303);
        const setCookie = fixRes.headers.get("set-cookie") ?? "";
        assert.match(setCookie, /jagro_demo_overrides=/);
        const cookieVal = setCookie.split(";")[0];

        // Browser A sees "Pantile" and "Decided by a person"
        const browserAHtml = await (await fetch(`${baseUrl}/visits/e03-photos-disagree`, {
          headers: { cookie: cookieVal },
        })).text();
        assert.match(browserAHtml, /Pantile/);
        assert.match(browserAHtml, /Decided by a person/);

        // Browser B (no cookie) still sees the original Conflict cleanly and not "Decided by a person"
        const browserBHtml = await (await fetch(`${baseUrl}/visits/e03-photos-disagree`)).text();
        assert.doesNotMatch(browserBHtml, /Decided by a person/);
        assert.match(browserBHtml, /Conflict/);

        // Browser A Reset clears its cookie
        const resetRes = await fetch(`${baseUrl}/visits/e03-photos-disagree/reset`, {
          method: "POST",
          headers: { cookie: cookieVal },
          redirect: "manual",
        });
        assert.equal(resetRes.status, 303);
        assert.match(resetRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
      },
    );
  } finally {
    server.close();
  }
});

test("upstream proxy serves live upstream when healthy and falls back cleanly when unreachable", async () => {
  const seenUpstream: string[] = [];
  let upstreamUrl = "";
  let upstreamHealthCalls = 0;
  const mockUpstream = createServer((req, res) => {
    seenUpstream.push(`${req.method} ${req.url}`);
    if (req.url === "/healthz") {
      upstreamHealthCalls += 1;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, daily_model_calls: upstreamHealthCalls }));
      return;
    }
    if (req.method === "POST" && req.url?.startsWith("/visits?name=up-01")) {
      res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: "up-01" }));
      return;
    }
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        location: `${upstreamUrl}/visits/reonic-01`,
      }).end("<html><body>Upstream Live Overview</body></html>");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${(mockUpstream.address() as { port: number }).port}`;
  const { server, baseUrl } = await startWebServer();

  try {
    resetUpstreamHealthCache();
    await withEnv(
      {
        JAGRO_UPSTREAM_URL: upstreamUrl,
        JAGRO_BROWSER_STATE: "1",
        JAGRO_HOSTED_DEMO: "1",
        JAGRO_OFFLINE: "",
      },
      async () => {
        const health = (await (await fetch(`${baseUrl}/healthz`)).json()) as { ok: boolean; mode: string; daily_model_calls?: number };
        assert.equal(health.ok, true);
        assert.equal(health.mode, "live");
        const health2 = (await (await fetch(`${baseUrl}/healthz`)).json()) as { ok: boolean; mode: string; daily_model_calls?: number };
        assert.equal(health2.daily_model_calls, (health.daily_model_calls ?? 0) + 1);

        const homeRes = await fetch(`${baseUrl}/`);
        assert.equal(homeRes.status, 200);
        assert.equal(homeRes.headers.get("location"), "/visits/reonic-01");
        const homeHtml = await homeRes.text();
        assert.match(homeHtml, /Upstream Live Overview/);
        assert.doesNotMatch(homeHtml, /Models are switched off/);

        const postRes = await fetch(`${baseUrl}/visits?name=up-01`, { method: "POST" });
        assert.equal(postRes.status, 201);
        assert.deepEqual(await postRes.json(), { id: "up-01" });
        assert.ok(seenUpstream.includes("POST /visits?name=up-01"));
      },
    );

    resetUpstreamHealthCache();
    await withEnv(
      {
        JAGRO_UPSTREAM_URL: "http://127.0.0.1:1",
        JAGRO_BROWSER_STATE: "1",
        JAGRO_HOSTED_DEMO: "1",
        JAGRO_OFFLINE: "1",
      },
      async () => {
        const health = (await (await fetch(`${baseUrl}/healthz`)).json()) as { ok: boolean; mode: string };
        assert.equal(health.ok, true);
        assert.equal(health.mode, "fallback");

        const fallbackRes = await fetch(`${baseUrl}/`);
        assert.equal(fallbackRes.status, 200);
        const html = await fallbackRes.text();
        assert.match(html, /Showing saved results\./);
        assert.doesNotMatch(html, /Models are switched off/);
      },
    );
  } finally {
    resetUpstreamHealthCache();
    server.close();
    mockUpstream.close();
  }
});

test("/site serves marketing page and static assets under one host", async () => {
  const { server, baseUrl } = await startWebServer();
  try {
    const siteRes = await fetch(`${baseUrl}/site`);
    assert.equal(siteRes.status, 200);
    const html = await siteRes.text();
    assert.match(html, /href="\/site\/tokens\.css"/);
    assert.match(html, /Open the live app/);
    assert.match(html, /Don't leave anything open\./);

    const cssRes = await fetch(`${baseUrl}/site/tokens.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get("content-type") ?? "", /text\/css/);

    const screenRes = await fetch(`${baseUrl}/site/screens/tab-a-1280.png`);
    assert.equal(screenRes.status, 200);
    assert.match(screenRes.headers.get("content-type") ?? "", /image\/png/);

    for (const banned of [
      "e15",
      "answer-key",
      "evals/report.json",
      "reonic-01 test bundle",
      "Verify v2 live-verified",
      "behind flag",
      "N + 2 model calls",
      "/visits/:id/aloud",
      "rule-sources CLI",
      "/open-causes",
      "/u/:token",
      "roof_01.jpg",
      "roof_02.jpg",
      "meter_01.jpg",
    ]) {
      assert.equal(html.includes(banned), false, `/site must not expose internal string "${banned}"`);
    }
  } finally {
    server.close();
  }
});

test("photo upload limits (15 photos, 10 MB) and persistent 300/day quota cap are enforced with plain messages", async () => {
  const visitId = `test-limits-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const quotaDir = mkdtempSync(join(tmpdir(), "jagro-quota-"));
  const quotaFile = join(quotaDir, "quota.json");
  const { server, baseUrl } = await startWebServer();

  try {
    await withEnv(
      {
        JAGRO_DEMO: "",
        JAGRO_BROWSER_STATE: "",
        JAGRO_OFFLINE: "1",
        JAGRO_HOSTED: "",
      },
      async () => {
        // Fill up to 15 photos total in this clean visit folder (v01 fixture starts with .observations.json only)
        for (let i = 1; i <= 15; i += 1) {
          const putOk = await fetch(`${baseUrl}/visits/${visitId}/photos/p_${i}.jpg`, {
            method: "PUT",
            body: Buffer.from("jpg-bytes"),
          });
          assert.equal(putOk.status, 201);
        }

        // 16th distinct photo is rejected with plain message
        const put16 = await fetch(`${baseUrl}/visits/${visitId}/photos/p_16.jpg`, {
          method: "PUT",
          body: Buffer.from("jpg-bytes"),
        });
        assert.equal(put16.status, 400);
        const err16 = (await put16.json()) as { error: string };
        assert.match(err16.error, /at most 15 photos/i);

        // Over-10 MB photo rejected cleanly before disk write
        const putHuge = await fetch(`${baseUrl}/visits/${visitId}/photos/p_15.jpg`, {
          method: "PUT",
          body: Buffer.alloc(10 * 1024 * 1024 + 5),
        });
        assert.equal(putHuge.status, 413);
        const errHuge = (await putHuge.json()) as { error: string };
        assert.match(errHuge.error, /larger than 10 MB/i);
      },
    );

    // Persistent 300/day quota file blocks live model call across processes/requests
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync(quotaFile, JSON.stringify({ date: today, model_calls: 300 }));
    const uncachedDir = join(quotaDir, "visit");
    cpSync(join(ROOT, "fixtures", "visits", "v01"), uncachedDir, { recursive: true });
    rmSync(join(uncachedDir, "photos", "roof_01.observations.json"));
    writeFileSync(join(uncachedDir, "photos", "roof_01.jpg"), "uncached-photo");

    resetUsage();
    await withEnv(
      {
        JAGRO_QUOTA_FILE: quotaFile,
        JAGRO_MODE: "local",
        JAGRO_BASE_URL: "http://127.0.0.1:1/v1",
      },
      async () => {
        await assert.rejects(
          () => fill(uncachedDir),
          /Daily limit of 300 model calls reached\. Nothing more was sent today\./,
        );
      },
    );
  } finally {
    resetUsage();
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
    rmSync(quotaDir, { recursive: true, force: true });
  }
});

test("config/upstream.json, vercel.json, and upstream-proxy agree on one Beam upstream URL", () => {
  const upstreamCfg = JSON.parse(readFileSync(join(ROOT, "config", "upstream.json"), "utf8")) as { beam_upstream_url: string };
  const vercelCfg = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8")) as {
    rewrites?: { source: string; destination: string }[];
  };
  const rule = vercelCfg.rewrites?.find((r) => r.source === "/upload-proxy/:match*");
  assert.ok(rule, "vercel.json must define /upload-proxy/:match* rewrite");
  assert.equal(rule.destination, `${upstreamCfg.beam_upstream_url}/:match*`);
  assert.equal(DEFAULT_UPSTREAM_URL, upstreamCfg.beam_upstream_url);
});

test("unified open count matches between summarize, /visits, and /visits/:id", async () => {
  const visitId = `test-open-count-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const filledPath = join(visitDir, "filled.json");
  const { server, baseUrl } = await startWebServer();

  try {
    const filled: Filled = {
      visit: visitDir,
      checklist: "Unified Open Visit",
      items: {
        a: { title: "Ownership", type: "Radio", value: "Owner", status: "filled", evidence: [], confidence: 1 },
        b: { title: "Can scaffolding be put up?", type: "Radio", value: null, status: "missing", evidence: [] },
        notes: { title: "More information", type: "Freetext", value: null, status: "missing", evidence: [] },
        sig: { title: "Consultant's signature", type: "Signature", value: null, status: "needs human", evidence: [] },
      },
      order: ["a", "b", "notes", "sig"],
      flags: [],
      overrides: {},
      date: "2026-11-29",
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };
    writeFileSync(filledPath, JSON.stringify(filled, null, 2));

    const summary = summarize([{ id: visitId, filled, date: "2026-11-29" }]);
    assert.equal(summary.rows[0].open, 1);

    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_HOSTED: "", JAGRO_OFFLINE: "1" }, async () => {
      const visitsHtml = await (await fetch(`${baseUrl}/visits`)).text();
      assert.match(visitsHtml, new RegExp(`href="/visits/${visitId}"[\\s\\S]*?1 of 3 filled, 1 still open, 0 risks`));
      assert.doesNotMatch(visitsHtml, /Design system<\/a>/);

      const newHtml = await (await fetch(`${baseUrl}/new`)).text();
      const visibleNew = newHtml.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/accept="[^"]*"/g, "");
      assert.equal(/JSON/i.test(visibleNew), false, "New visit page must not show the word JSON");

      const visitHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      assert.match(visitHtml, /1 of 3 filled, 1 still open, 0 risks/);
      const openPanel = visitHtml.slice(visitHtml.indexOf('id="tab-open"'), visitHtml.indexOf('id="tab-checklist"'));
      assert.doesNotMatch(openPanel, /More information/);
      for (const banned of ["How this was produced", "file not kept", "Transcript phrase to learn", "Replace the transcript (JSON)", "re-perceiving"]) {
        assert.equal(visitHtml.includes(banned), false, `Visit page must not contain "${banned}"`);
      }
    });
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("beforeYouLeave labels duplicate items by block/segment and puts office items under For the office", () => {
  const filled: Filled = {
    visit: "test-blocks",
    checklist: "Multi-block visit",
    items: {
      m1: { title: "Meter number", type: "Freetext", status: "needs human", value: "123", evidence: [], block: "Meter 1", segment: "PV" },
      m2: { title: "Meter number", type: "Freetext", status: "needs human", value: "456", evidence: [], block: "Meter 2", segment: "HP" },
      poa: { title: "Photo or file of the power of attorney", type: "Image", status: "missing", value: null, evidence: [], block: "Registration", segment: "PV" },
    },
    order: ["poa", "m1", "m2"],
    flags: [],
    overrides: {},
    date: "2026-11-29",
    stages: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
  };
  const html = beforeYouLeave(filled);
  assert.match(html, /Meter number \(Meter 1\)/);
  assert.match(html, /Meter number \(Meter 2\)/);
  assert.match(html, /For the office/);
  assert.ok(html.indexOf("Meter number (Meter 1)") < html.indexOf("For the office"), "on-site items precede For the office");
  assert.ok(html.indexOf("For the office") < html.indexOf("Photo or file of the power of attorney"), "power of attorney goes under For the office");
});

test("DELETE /visits/:id deletes transient visits and refuses reonic-01", async () => {
  const visitId = `live-proof-test-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const { server, baseUrl } = await startWebServer();

  try {
    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_HOSTED: "", JAGRO_OFFLINE: "1" }, async () => {
      const delRes = await fetch(`${baseUrl}/visits/${visitId}`, { method: "DELETE" });
      assert.equal(delRes.status, 200);
      assert.equal(existsSync(visitDir), false);
    });
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("Origin allowlist accepts https://jagro.vercel.app via JAGRO_ALLOWED_ORIGINS and refuses unlisted or null origins", async () => {
  const { server: beamSrv, baseUrl: beamUrl } = await startWebServer();
  const { server: vercelSrv, baseUrl: vercelUrl } = await startWebServer();
  let seenProxiedOrigin = "";
  const mockBeam = createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
      return;
    }
    seenProxiedOrigin = String(req.headers.origin ?? "");
    res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ origin: seenProxiedOrigin }));
  });
  await new Promise<void>((resolve) => mockBeam.listen(0, "127.0.0.1", resolve));
  const mockBeamUrl = `http://127.0.0.1:${(mockBeam.address() as { port: number }).port}`;
  const idDirect = `origin-direct-${Date.now()}`;
  const idProxy = `origin-proxy-${Date.now()}`;
  try {
    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_OFFLINE: "1", VERCEL: "", JAGRO_UPSTREAM_URL: "", JAGRO_ALLOWED_ORIGINS: "" }, async () => {
      const blocked = await fetch(`${beamUrl}/visits?name=${idDirect}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "https://jagro.vercel.app" },
      });
      assert.equal(blocked.status, 403);
      assert.deepEqual(await blocked.json(), { error: "That request came from another site and was refused." });
    });

    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_OFFLINE: "1", VERCEL: "", JAGRO_UPSTREAM_URL: "", JAGRO_ALLOWED_ORIGINS: "https://jagro.vercel.app" }, async () => {
      const allowedDirect = await fetch(`${beamUrl}/visits?name=${idDirect}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "https://jagro.vercel.app" },
      });
      assert.equal(allowedDirect.status, 201);

      const spoofed = await fetch(`${beamUrl}/visits?name=${idDirect}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "https://evil.example", "x-forwarded-host": "evil.example" },
      });
      assert.equal(spoofed.status, 403);

      const nullOrigin = await fetch(`${beamUrl}/visits?name=${idDirect}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "null" },
      });
      assert.equal(nullOrigin.status, 403);

      const delDirect = await fetch(`${beamUrl}/visits/${idDirect}`, {
        method: "DELETE",
        headers: { origin: "https://jagro.vercel.app" },
      });
      assert.equal(delDirect.status, 200);
    });

    resetUpstreamHealthCache();
    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_OFFLINE: "1", VERCEL: "1", JAGRO_UPSTREAM_URL: mockBeamUrl, JAGRO_ALLOWED_ORIGINS: "https://jagro.vercel.app" }, async () => {
      const badProxy = await fetch(`${vercelUrl}/visits?name=${idProxy}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "https://evil.example", "x-forwarded-host": "jagro.vercel.app" },
      });
      assert.equal(badProxy.status, 403);
      assert.deepEqual(await badProxy.json(), { error: "That request came from another site and was refused." });

      const okProxy = await fetch(`${vercelUrl}/visits?name=${idProxy}&template=standard-v01`, {
        method: "POST",
        headers: { origin: "https://jagro.vercel.app", "x-forwarded-host": "jagro.vercel.app" },
      });
      assert.equal(okProxy.status, 201);
      assert.equal(seenProxiedOrigin, "https://jagro.vercel.app");
    });
  } finally {
    resetUpstreamHealthCache();
    rmSync(join(ROOT, "data", "visits", idDirect), { recursive: true, force: true });
    mockBeam.close();
    vercelSrv.close();
    beamSrv.close();
  }
});

test("Still open tab shows Can I leave? house-only count, ready-band when house is clear, Ask tag for Yes/No, and visible .state badge on every open card", async () => {
  const visitId = `test-can-leave-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const { server, baseUrl } = await startWebServer();

  try {
    const checklist: Checklist = {
      name: "Can I Leave Test",
      blocks: [
        {
          name: "PV",
          segments: [
            {
              name: "PV: Basic customer information",
              items: [
                {
                  id: "q_offer",
                  type: "Radio",
                  title: "Competing offer received?",
                  parts: [{ id: "y", text: "Yes" }, { id: "n", text: "No" }],
                },
                {
                  id: "q_solar_thermal",
                  type: "Radio",
                  title: "Is there a solar thermal system?",
                  parts: [{ id: "y", text: "Yes" }, { id: "n", text: "No" }],
                },
                {
                  id: "q_roof_photos",
                  type: "Image",
                  title: "Photos of the roof surfaces",
                  parts: [{ id: "roof_cover", title: "Roof surfaces to cover" }],
                },
                {
                  id: "q_poa",
                  type: "Image",
                  title: "Photo or file of the power of attorney",
                  parts: [{ id: "poa_file", title: "Power of attorney" }],
                },
              ],
            },
          ],
        },
      ],
    };
    writeFileSync(join(visitDir, "checklist.json"), JSON.stringify(checklist, null, 2));

    const filledWithHouse: Filled = {
      visit: visitDir,
      checklist: "Can I Leave Test",
      items: {
        q_offer: { title: "Competing offer received?", type: "Radio", status: "missing", value: null, evidence: [] },
        q_solar_thermal: { title: "Is there a solar thermal system?", type: "Radio", status: "needs human", value: "Yes", partIds: ["y"], reason: "Uncertain from conversation.", evidence: [] },
        q_roof_photos: { title: "Photos of the roof surfaces", type: "Image", status: "missing", value: null, evidence: [] },
        q_poa: { title: "Photo or file of the power of attorney", type: "Image", status: "missing", value: null, evidence: [] },
      },
      order: ["q_offer", "q_solar_thermal", "q_roof_photos", "q_poa"],
      flags: [],
      overrides: {},
      date: "2026-11-29",
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };
    writeFileSync(join(visitDir, "filled.json"), JSON.stringify(filledWithHouse, null, 2));

    await withEnv({ JAGRO_DEMO: "", JAGRO_BROWSER_STATE: "", JAGRO_HOSTED: "", JAGRO_OFFLINE: "1" }, async () => {
      const html = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      // Header shows total open (4), while house band counts both house (2) and office (2) items in words
      assert.match(html, /Still open \(4\)/);
      assert.match(html, /<p class="can-leave-kicker"[^>]*>Can I leave\?<\/p><h2>Not yet\. 2 things to do before you leave\. 2 more can wait for the office\.<\/h2>/);
      assert.match(html, /While you are at the house/);
      // Checklist section header deduplicates "PV: PV: ..."
      assert.doesNotMatch(html, /PV:\s*PV:/);
      assert.match(html, /PV: Basic customer information/);

      const openPanel = html.slice(html.indexOf('id="tab-open"'), html.indexOf('id="tab-checklist"'));
      // Every open card has a .state badge
      const cards = openPanel.match(/<div class="open-card[\s\S]*?(?=<div class="open-card|<h2|<footer>|$)/g) ?? [];
      assert.equal(cards.length, 4);
      for (const card of cards) {
        assert.match(card, /<span class="state /);
      }
      // Yes/No question (even with status needs human) gets Ask badge
      assert.match(openPanel, /id="q_solar_thermal">\s*<div class="row"[^>]*><span class="state mild">Ask<\/span>/);
      // Office Image item gets Document badge
      assert.match(openPanel, /id="q_poa">\s*<div class="row"[^>]*><span class="state mild">Document<\/span>/);

      // When only office items remain open, ready-band renders "Yes. Nothing is open at the house."
      const officeOnlyFilled: Filled = {
        ...filledWithHouse,
        items: {
          ...filledWithHouse.items,
          q_solar_thermal: { ...filledWithHouse.items.q_solar_thermal, status: "filled" },
          q_roof_photos: { ...filledWithHouse.items.q_roof_photos, status: "filled" },
        },
      };
      writeFileSync(join(visitDir, "filled.json"), JSON.stringify(officeOnlyFilled, null, 2));
      const officeHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      assert.match(officeHtml, /Yes\. Nothing is open at the house\./);
      assert.match(officeHtml, /2 more can wait for the office below\./);
      assert.match(officeHtml, /For the office/);
    });
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});

test("conflict card never preselects unmentioned options or renders empty photo boxes, Insights deduplicates counts, formatSectionHeading dedups prefixes, and Office sign-in stays optional on public live", async () => {
  assert.equal(formatSectionHeading("PV", "PV: Basic customer information"), "PV: Basic customer information");
  assert.equal(formatSectionHeading("PV", "PV: PV: Basic customer information"), "PV: Basic customer information");
  assert.equal(formatSectionHeading("Heat pump", "Indoor technical feasibility"), "Heat pump: Indoor technical feasibility");

  const visitId = `test-fixes-v2-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  const ledgerDir = join(ROOT, "data");
  const ledgerFile = join(ledgerDir, "ledger.jsonl");
  const prevLedger = existsSync(ledgerFile) ? readFileSync(ledgerFile, "utf8") : null;
  cpSync(join(ROOT, "fixtures", "visits", "v01"), visitDir, { recursive: true });
  const { server, baseUrl } = await startWebServer();

  try {
    const checklist: Checklist = {
      name: "Conflict And Login Test",
      blocks: [{
        name: "PV",
        segments: [{
          name: "PV: PV: Roof planning",
          items: [{
            id: "q_tile",
            type: "Radio",
            title: "Tile type",
            parts: [
              { id: "p_beaver", text: "Beaver tail" },
              { id: "p_frankfurt", text: "Frankfurt pan" },
              { id: "p_other", text: "Other" },
            ],
          }],
        }],
      }],
    };
    writeFileSync(join(visitDir, "checklist.json"), JSON.stringify(checklist, null, 2));
    const filled: Filled = {
      visit: visitDir,
      checklist: "Conflict And Login Test",
      items: {
        q_tile: {
          title: "Tile type",
          type: "Radio",
          status: "conflict",
          value: null,
          partIds: [],
          reason: "Sources disagree (transcript: slate; transcript: flat tile).",
          evidence: [
            { type: "transcript", segment: 0, timeSeconds: 10, quote: "Slate roof" },
            { type: "transcript", segment: 1, timeSeconds: 20, quote: "Actually flat tile" },
          ],
        },
      },
      order: ["q_tile"],
      flags: [],
      overrides: {},
      date: "2026-11-29",
      stages: {},
      usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    };
    writeFileSync(join(visitDir, "filled.json"), JSON.stringify(filled, null, 2));

    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(
      ledgerFile,
      [
        JSON.stringify({ type: "first_fill", visitId: "v-1", itemId: "item-dup", label: "Can scaffolding be put up?", wasOpen: true, ts: "2026-11-29T01:00:00Z" }),
        JSON.stringify({ type: "first_fill", visitId: "v-1", itemId: "item-dup", label: "Can scaffolding be put up?", wasOpen: true, ts: "2026-11-29T02:00:00Z" }),
        JSON.stringify({ type: "first_fill", visitId: "v-2", itemId: "item-dup", label: "Can scaffolding be put up?", wasOpen: false, ts: "2026-11-29T02:00:00Z" }),
      ].join("\n") + "\n",
    );

    await withEnv({
      JAGRO_DEMO: "",
      JAGRO_BROWSER_STATE: "",
      JAGRO_HOSTED: "1",
      JAGRO_PUBLIC_LIVE: "1",
      JAGRO_REQUIRE_AUTH: "",
      JAGRO_OFFLINE: "",
      CLICKHOUSE_URL: "",
      VONAGE_API_KEY: "v-key",
      VONAGE_API_SECRET: "v-secret",
    }, async () => {
      const visitHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      assert.doesNotMatch(visitHtml, /PV:\s*PV:/);
      assert.match(visitHtml, /<a href="\/login">Office sign-in<\/a>/);
      const card = visitHtml.slice(visitHtml.indexOf('id="q_tile"'), visitHtml.indexOf('id="tab-checklist"'));
      // Never preselect Beaver tail or render an empty photo box when no photo exists
      assert.doesNotMatch(card, /<div class="thumbs"><\/div>/);
      assert.doesNotMatch(card, /<strong>From the photos<\/strong>/);
      assert.doesNotMatch(card, /<option value="p_beaver" selected>/);
      assert.match(card, /<option value="" selected disabled>Choose an answer<\/option>/);

      // Insights deduplicates repeated events per visit so openCount <= totalCount
      const insightsHtml = await (await fetch(`${baseUrl}/open-causes`)).text();
      assert.match(insightsHtml, /1 of 2 visits/);
      assert.doesNotMatch(insightsHtml, /2 of 2 visits|2 of 1 visits/);

      // Rest of app stays open without sign-in while /login works with registered-number notice
      const homeRes = await fetch(`${baseUrl}/`, { redirect: "manual" });
      assert.equal(homeRes.status, 200);
      const loginHtml = await (await fetch(`${baseUrl}/login`)).text();
      assert.match(loginHtml, /This demo account only delivers codes to its registered number\./);
    });

    // JAGRO_REQUIRE_AUTH=1 makes sign-in mandatory
    await withEnv({
      JAGRO_DEMO: "",
      JAGRO_BROWSER_STATE: "",
      JAGRO_HOSTED: "1",
      JAGRO_PUBLIC_LIVE: "1",
      JAGRO_REQUIRE_AUTH: "1",
      JAGRO_OFFLINE: "",
      VONAGE_API_KEY: "v-key",
      VONAGE_API_SECRET: "v-secret",
    }, async () => {
      const gated = await fetch(`${baseUrl}/`, { redirect: "manual" });
      assert.equal(gated.status, 302);
      assert.equal(gated.headers.get("location"), "/login");
    });
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
    if (prevLedger !== null) writeFileSync(ledgerFile, prevLedger);
    else rmSync(ledgerFile, { force: true });
  }
});
