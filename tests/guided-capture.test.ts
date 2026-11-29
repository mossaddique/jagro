/**
 * Unit and integration tests for Guided Phone Capture (`photo-quality.ts` and `guided-capture.ts`):
 * - Zero-dependency server pixel checks (dark, blurred, glare, sharp, sky-safe roof, PNG + baseline JPEG)
 * - Entry points on `/new`, `/visits/:id`, `/visits/:id/capture`, and `?slot=...`
 * - Rejected photos never pollute `<visit>/photos/` and spend 0 model calls on pixel failures
 * - Wrong-subject detection via Stage 1 `perceive`, cross-slot filing at 0 extra calls,
 *   `Keep anyway` and `Skip for now` escape hatches, iOS `image.jpg` collision safety,
 *   and 0 duplicate `perceive` calls when `fill()` runs afterwards.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fill } from "../packages/pipeline/src/fill.ts";
import {
  analyzePhotoPixels,
  decodeJpegLuma,
  decodePngLuma,
  encodeRgbPng,
} from "../packages/pipeline/src/photo-quality.ts";
import { resetUsage } from "../packages/providers/src/index.ts";
import { handle } from "../packages/web/src/server.ts";

const ROOT = join(import.meta.dirname, "..");

function makeDarkPng(w = 160, h = 120): Buffer {
  return encodeRgbPng(w, h, (x, y) => {
    const v = 10 + ((x + y) % 8);
    return [v, v, v];
  });
}

function makeBlurredPng(w = 160, h = 120): Buffer {
  // Smooth low-frequency gradient around mid-gray (meanLuminance ~125, Laplacian variance < 5)
  return encodeRgbPng(w, h, (x, y) => {
    const v = Math.round(95 + 55 * Math.sin((x / w) * Math.PI) * Math.sin((y / h) * Math.PI));
    return [v, v, v];
  });
}

function makeGlarePng(w = 160, h = 120): Buffer {
  // Bright flash reflection covering the center of a glossy panel
  return encodeRgbPng(w, h, (x, y) => {
    const inFlash = x >= w * 0.2 && x <= w * 0.8 && y >= h * 0.25 && y <= h * 0.85;
    if (inFlash) return [255, 255, 255];
    const base = ((x >> 3) + (y >> 3)) % 2 === 0 ? 150 : 195;
    return [base, base, base];
  });
}

function makeSharpSitePng(seed = 1, w = 160, h = 120): Buffer {
  // High-contrast crisp grid + equipment bars (meanLuminance ~125, high Laplacian sharpness, no glare)
  return encodeRgbPng(w, h, (x, y) => {
    const cell = ((Math.floor((x + seed * 3) / 6) + Math.floor(y / 6)) % 2) === 0;
    const labelBar = y % 19 < 3 && x > 18 && x < w - 18;
    const lum = labelBar ? 32 : cell ? 175 : 78;
    return [lum, Math.min(220, lum + (seed % 7)), Math.max(25, lum - (seed % 5))];
  });
}

function makeOutdoorRoofWithSkyPng(w = 160, h = 120): Buffer {
  // Bright overcast white sky in top 22% of frame, sharp dark clay tiles below: must NOT false-trigger glare.
  return encodeRgbPng(w, h, (x, y) => {
    if (y < h * 0.22) return [253, 253, 253];
    const tile = ((Math.floor(x / 5) + Math.floor(y / 5)) % 2) === 0;
    return tile ? [155, 72, 54] : [88, 42, 34];
  });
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

async function startWebServer(): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      res.statusCode = 500;
      res.end((err as Error).message);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

test("pure-TypeScript pixel analyzer flags dark, blurred, and glare photos while passing sharp and sky-lit roof photos", () => {
  const dark = analyzePhotoPixels(makeDarkPng());
  assert.equal(dark.passed, false);
  assert.equal(dark.issue, "dark");
  assert.match(dark.reason, /too dark/i);
  assert.equal(dark.metrics.decodedOnServer, true);

  const blurred = analyzePhotoPixels(makeBlurredPng());
  assert.equal(blurred.passed, false);
  assert.equal(blurred.issue, "blurred");
  assert.match(blurred.reason, /looks blurred/i);
  assert.equal(blurred.metrics.decodedOnServer, true);

  const glare = analyzePhotoPixels(makeGlarePng());
  assert.equal(glare.passed, false);
  assert.equal(glare.issue, "glare");
  assert.match(glare.reason, /glare/i);

  const sharp = analyzePhotoPixels(makeSharpSitePng(1));
  assert.equal(sharp.passed, true);
  assert.equal(sharp.issue, null);
  assert.ok(sharp.metrics.laplacianVariance >= 45);

  const roofSky = analyzePhotoPixels(makeOutdoorRoofWithSkyPng());
  assert.equal(roofSky.passed, true, `Outdoor roof with sky should pass, got ${roofSky.issue}: ${roofSky.reason}`);
  assert.ok(decodePngLuma(makeSharpSitePng(2)) !== null);
});

test("baseline JPEG decoder decodes real JPEG files on the server with zero dependencies", () => {
  if (!existsSync("/usr/bin/sips")) return;
  const tmp = mkdtempSync(join(tmpdir(), "jagro-jpeg-test-"));
  try {
    const sharpPngPath = join(tmp, "sharp.png");
    const sharpJpgPath = join(tmp, "sharp.jpg");
    const darkPngPath = join(tmp, "dark.png");
    const darkJpgPath = join(tmp, "dark.jpg");
    writeFileSync(sharpPngPath, makeSharpSitePng(3, 320, 240));
    writeFileSync(darkPngPath, makeDarkPng(320, 240));
    execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", sharpPngPath, "--out", sharpJpgPath], { stdio: "ignore" });
    execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", darkPngPath, "--out", darkJpgPath], { stdio: "ignore" });

    const sharpJpg = readFileSync(sharpJpgPath);
    const decodedSharp = decodeJpegLuma(sharpJpg);
    assert.ok(decodedSharp !== null, "Baseline JPEG should decode in pure TypeScript");
    assert.equal(decodedSharp!.origWidth, 320);
    assert.equal(decodedSharp!.origHeight, 240);

    const sharpVerdict = analyzePhotoPixels(sharpJpg);
    assert.equal(sharpVerdict.metrics.decodedOnServer, true);
    assert.equal(sharpVerdict.passed, true);

    const darkVerdict = analyzePhotoPixels(readFileSync(darkJpgPath));
    assert.equal(darkVerdict.metrics.decodedOnServer, true);
    assert.equal(darkVerdict.passed, false);
    assert.equal(darkVerdict.issue, "dark");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("entry points on /new, /visits/:id, /visits/:id/capture, ?slot=..., empty checklist, offline note, and demo guard", async () => {
  const visitId = `test-demo-cap-${Date.now()}`;
  const emptyVisitId = `test-demo-empty-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  const emptyDir = join(ROOT, "data", "visits", emptyVisitId);
  mkdirSync(join(visitDir, "photos"), { recursive: true });
  cpSync(join(ROOT, "fixtures", "visits", "v01", "checklist.json"), join(visitDir, "checklist.json"));

  mkdirSync(emptyDir, { recursive: true });
  writeFileSync(
    join(emptyDir, "checklist.json"),
    JSON.stringify({
      name: "Conversation Only Survey",
      blocks: [
        {
          name: "General",
          segments: [
            {
              name: "Basics",
              items: [{ id: "q1", type: "Radio", title: "Owner?", parts: [{ id: "p1", text: "Yes" }, { id: "p2", text: "No" }] }],
            },
          ],
        },
      ],
    }),
  );

  const { server, baseUrl } = await startWebServer();
  try {
    await withEnv({ GEMINI_API_KEY: "", JAGRO_OFFLINE: "1", JAGRO_DEMO: "" }, async () => {
      // 1. /new has Guided phone capture secondary action + client downscaler
      const newRes = await fetch(`${baseUrl}/new`);
      assert.equal(newRes.status, 200);
      const newHtml = await newRes.text();
      assert.match(newHtml, /id="guided-capture-btn">Guided phone capture<\/button>/);
      assert.match(newHtml, /jagroPrepareAndInspectPhoto/);

      // 2. Unfilled /visits/:id has Guided capture link
      const unfilledHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      assert.match(unfilledHtml, new RegExp(`/visits/${visitId}/capture`));

      // 3. Fill offline so open Image slots appear on Still open & Checklist tabs
      await fetch(`${baseUrl}/visits/${visitId}/fill`, { method: "POST", redirect: "manual" });
      const filledHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
      assert.match(filledHtml, new RegExp(`/visits/${visitId}/capture\\?slot=roof_photos%3Ap1`));
      assert.match(filledHtml, new RegExp(`/visits/${visitId}/capture"`));

      // 4. /visits/:id/capture renders Photo 1 of N, offline note, camera controls, and slot list
      const capRes = await fetch(`${baseUrl}/visits/${visitId}/capture`);
      assert.equal(capRes.status, 200);
      const capHtml = await capRes.text();
      assert.match(capHtml, /Photo 1 of 4/);
      assert.match(capHtml, /0 of 4 required photos filled/);
      assert.match(capHtml, /Offline mode is active/);
      assert.match(capHtml, /Take photo/);
      assert.match(capHtml, /Skip for now/);
      assert.match(capHtml, /Finish and fill checklist/);

      // 5. Slot-focused ?slot=house_connection_photos:p1 focuses directly on Photo 3 of 4
      const focusedHtml = await (await fetch(`${baseUrl}/visits/${visitId}/capture?slot=house_connection_photos:p1`)).text();
      assert.match(focusedHtml, /Photo 3 of 4/);
      assert.match(focusedHtml, /House connection box and main fuse/);

      // 6. Checklist with 0 Image slots renders clean empty state
      const emptyCapHtml = await (await fetch(`${baseUrl}/visits/${emptyVisitId}/capture`)).text();
      assert.match(emptyCapHtml, /No required photos on this checklist\./);
      assert.match(emptyCapHtml, /Open visit/);

      // 7. /design documents Guided capture component
      const designHtml = await (await fetch(`${baseUrl}/design`)).text();
      assert.match(designHtml, /Guided capture/);
    });

    // 8. Demo mode refuses capture mutations with 403
    await withEnv({ JAGRO_DEMO: "1" }, async () => {
      const blockedCheck = await fetch(`${baseUrl}/visits/${visitId}/capture-check?slot=roof_photos:p1&filename=a.png`, {
        method: "POST",
        body: makeSharpSitePng(1),
      });
      assert.equal(blockedCheck.status, 403);

      const blockedSkip = await fetch(`${baseUrl}/visits/${visitId}/capture-skip`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slotId: "roof_photos:p1" }),
      });
      assert.equal(blockedSkip.status, 403);
    });
  } finally {
    server.close();
    rmSync(visitDir, { recursive: true, force: true });
    rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("guided capture end-to-end: rejects dark/blurred/glare at 0 calls, catches wrong subject, cross-files at 0 extra calls, honors Keep anyway, and spends 0 duplicate Perceive calls on fill()", async () => {
  const modelCalls: { stage: string; text: string }[] = [];
  const mockModel = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const stage = parsed.response_format?.json_schema?.name as string;
      const parts = (parsed.messages?.[1]?.content ?? []) as { type: string; text?: string }[];
      const text = parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n");
      modelCalls.push({ stage, text });

      let reply: unknown = {};
      if (stage === "perceive") {
        const fileMatch = text.match(/Photo file:\s*(\S+)/);
        const file = fileMatch ? fileMatch[1] : "";
        if (file.includes("roof")) {
          reply = {
            category: "roof",
            observations: [{ fact: "roof_covering", value: "clay pantiles", confidence: 0.92 }],
            quality: { blur: false, usable: true },
          };
        } else if (file.includes("cabinet") || file.includes("photo-02")) {
          reply = {
            category: "meter_cabinet",
            observations: [
              { fact: "cabinet_backing", value: "plastic/metal enclosure", confidence: 0.9 },
              { fact: "fuse_type", value: "circuit breakers", confidence: 0.92 },
            ],
            quality: { blur: false, usable: true },
          };
        } else if (file.includes("hak") || file.includes("photo-03")) {
          reply = {
            category: "house_connection",
            observations: [{ fact: "main_fuse_rating_a", value: "63", confidence: 0.9 }],
            quality: { blur: false, usable: true },
          };
        } else if (file.includes("hp")) {
          reply = {
            category: "heat_pump_location",
            observations: [{ fact: "distance_to_neighbour_m", value: "8", confidence: 0.85 }],
            quality: { blur: false, usable: true },
          };
        } else {
          reply = {
            category: "other",
            observations: [],
            quality: { blur: false, usable: true },
          };
        }
      } else if (stage === "listen") {
        reply = {
          facts: [
            {
              key: "interests",
              value: ["pv", "heat pump"],
              segment: 0,
              quote: "interested in PV and a heat pump",
              confidence: 0.95,
            },
          ],
        };
      } else if (stage === "verify") {
        reply = { checks: [] };
      }
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      );
    });
  });
  await new Promise<void>((resolve) => mockModel.listen(0, "127.0.0.1", resolve));
  const modelPort = (mockModel.address() as { port: number }).port;

  const visitId = `test-demo-flow-${Date.now()}`;
  const visitDir = join(ROOT, "data", "visits", visitId);
  mkdirSync(join(visitDir, "photos"), { recursive: true });
  cpSync(join(ROOT, "fixtures", "visits", "v01", "checklist.json"), join(visitDir, "checklist.json"));
  writeFileSync(
    join(visitDir, "transcript.json"),
    JSON.stringify({
      meetingName: "Guided capture visit",
      segments: [{ timeSeconds: 5, speaker: "Homeowner", text: "We are interested in PV and a heat pump." }],
    }),
  );

  const { server, baseUrl } = await startWebServer();
  try {
    await withEnv(
      {
        JAGRO_MODE: "local",
        JAGRO_LISTEN_STYLE: "whole",
        JAGRO_BASE_URL: `http://127.0.0.1:${modelPort}/v1`,
        JAGRO_OFFLINE: "",
        JAGRO_DEMO: "",
      },
      async () => {
        resetUsage();

        // 1. Dark photo rejected with plain reason, 0 model calls, not saved to disk
        const darkRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=meter_cabinet_photos:p1&filename=dark_cellar.png`,
          { method: "POST", body: makeDarkPng() },
        );
        assert.equal(darkRes.status, 200);
        const darkJson = (await darkRes.json()) as { accepted: boolean; issue: string; reason: string };
        assert.equal(darkJson.accepted, false);
        assert.equal(darkJson.issue, "dark");
        assert.match(darkJson.reason, /too dark/i);
        assert.equal(modelCalls.length, 0);
        assert.equal(existsSync(join(visitDir, "photos", "dark_cellar.png")), false);

        // 2. Blurred photo rejected with plain reason, 0 model calls, not saved to disk
        const blurRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=meter_cabinet_photos:p1&filename=blur_cabinet.png`,
          { method: "POST", body: makeBlurredPng() },
        );
        const blurJson = (await blurRes.json()) as { accepted: boolean; issue: string; reason: string };
        assert.equal(blurJson.accepted, false);
        assert.equal(blurJson.issue, "blurred");
        assert.match(blurJson.reason, /looks blurred/i);
        assert.equal(modelCalls.length, 0);
        assert.equal(existsSync(join(visitDir, "photos", "blur_cabinet.png")), false);

        // 3. Wrong subject: uploading sharp roof photo onto meter_cabinet slot
        const roofPng = makeSharpSitePng(11);
        const wrongRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=meter_cabinet_photos:p1&filename=roof_sharp.png`,
          { method: "POST", body: roofPng },
        );
        const wrongJson = (await wrongRes.json()) as {
          accepted: boolean;
          issue: string;
          reason: string;
          detectedCategory: string;
          suggestedSlot: { slotId: string; displayLabel: string } | null;
        };
        assert.equal(wrongJson.accepted, false);
        assert.equal(wrongJson.issue, "wrong_subject");
        assert.equal(wrongJson.detectedCategory, "roof");
        assert.match(wrongJson.reason, /looks like the roof, not the meter cabinet/i);
        assert.equal(wrongJson.suggestedSlot?.slotId, "roof_photos:p1");
        // Rejected wrong-subject photo must NOT remain in <visit>/photos/
        assert.equal(existsSync(join(visitDir, "photos", "roof_sharp.png")), false);
        assert.equal(modelCalls.filter((c) => c.stage === "perceive").length, 1);

        // 4. Cross-slot filing: save that exact roof photo under roof_photos:p1 -> 0 extra Perceive calls!
        const crossFileRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=roof_photos:p1&filename=roof_sharp.png`,
          { method: "POST", body: roofPng },
        );
        const crossJson = (await crossFileRes.json()) as { accepted: boolean; capturedCount: number };
        assert.equal(crossJson.accepted, true);
        assert.equal(crossJson.capturedCount, 1);
        assert.equal(modelCalls.filter((c) => c.stage === "perceive").length, 1, "Cross-filing must reuse SHA-256 Perceive cache");
        assert.equal(existsSync(join(visitDir, "photos", "roof_sharp.png")), true);
        assert.equal(existsSync(join(visitDir, "photos", "roof_sharp.observations.json")), true);

        // 5. Two generic iOS `image.png` camera uploads do not overwrite each other across slots
        const cabRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=meter_cabinet_photos:p1&filename=image.png`,
          { method: "POST", body: makeSharpSitePng(22) },
        );
        const cabJson = (await cabRes.json()) as { accepted: boolean; savedFile: string };
        assert.equal(cabJson.accepted, true);
        assert.equal(cabJson.savedFile, "photo-02.png");

        const hakRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=house_connection_photos:p1&filename=image.png`,
          { method: "POST", body: makeSharpSitePng(33) },
        );
        const hakJson = (await hakRes.json()) as { accepted: boolean; savedFile: string };
        assert.equal(hakJson.accepted, true);
        assert.equal(hakJson.savedFile, "photo-03.png");
        assert.notEqual(cabJson.savedFile, hakJson.savedFile);

        // 6. Skip for now + Keep anyway escape hatches on the 4th slot
        const skipRes = await fetch(`${baseUrl}/visits/${visitId}/capture-skip`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slotId: "hp_location_photos:p1" }),
        });
        const skipJson = (await skipRes.json()) as { slots: { slotId: string; status: string }[] };
        assert.equal(skipJson.slots.find((s) => s.slotId === "hp_location_photos:p1")?.status, "skipped");

        const keepRes = await fetch(
          `${baseUrl}/visits/${visitId}/capture-check?slot=hp_location_photos:p1&filename=hp_blur_override.png&keep=1`,
          { method: "POST", body: makeBlurredPng() },
        );
        const keepJson = (await keepRes.json()) as { accepted: boolean; capturedCount: number; totalSlots: number };
        assert.equal(keepJson.accepted, true);
        assert.equal(keepJson.capturedCount, 4);
        assert.equal(keepJson.totalSlots, 4);

        // 7. Subsequent fill() spends ZERO duplicate Perceive calls and fills all 4 Image items!
        const perceiveBeforeFill = modelCalls.filter((c) => c.stage === "perceive").length;
        const filled = await fill(visitDir);
        const perceiveAfterFill = modelCalls.filter((c) => c.stage === "perceive").length;
        assert.equal(perceiveAfterFill, perceiveBeforeFill, "fill() must spend 0 duplicate Perceive calls");

        assert.equal(filled.items.roof_photos.status, "filled");
        assert.equal(filled.items.meter_cabinet_photos.status, "filled");
        assert.equal(filled.items.house_connection_photos.status, "filled");
        assert.equal(filled.items.hp_location_photos.status, "filled");
        assert.equal(filled.items.roof_tile_type.status, "filled");
        assert.equal(filled.items.roof_tile_type.value, "Pantile");
      },
    );
  } finally {
    server.close();
    mockModel.close();
    rmSync(visitDir, { recursive: true, force: true });
  }
});
