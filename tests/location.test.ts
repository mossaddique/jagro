/** Unit and HTTP tests for optional visit location intake. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Checklist, Filled } from "../packages/pipeline/src/types.ts";
import {
  normalizeVisitAddress,
  readVisitAddress,
  writeVisitAddress,
} from "../packages/web/src/location-intake.ts";

const tmpDataDir = mkdtempSync(join(tmpdir(), "jagro-location-test-"));
process.env.JAGRO_DATA_DIR = tmpDataDir;
process.env.JAGRO_OFFLINE = "1";
delete process.env.JAGRO_DEMO;
delete process.env.JAGRO_BROWSER_STATE;
delete process.env.VERCEL;

const { handle } = await import("../packages/web/src/server.ts");

const SAMPLE_CHECKLIST: Checklist = {
  name: "Location Test Visit",
  blocks: [
    {
      name: "Roof",
      segments: [
        {
          name: "General",
          items: [
            {
              id: "roof_type",
              type: "Radio",
              title: "Roof covering",
              parts: [
                { id: "tiles", text: "Clay tiles" },
                { id: "metal", text: "Metal" },
              ],
            },
          ],
        },
      ],
    },
  ],
};

async function startServer(): Promise<{ server: Server; baseUrl: string }> {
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

test("normalizeVisitAddress trims, collapses whitespace, and caps at 240 chars", () => {
  assert.equal(normalizeVisitAddress(undefined), "");
  assert.equal(normalizeVisitAddress(null), "");
  assert.equal(normalizeVisitAddress("  14  Solar\n  Way \t Berlin  "), "14 Solar Way Berlin");
  const long = "a".repeat(300);
  assert.equal(normalizeVisitAddress(long).length, 240);
});

test("writeVisitAddress and readVisitAddress persist, sync filled.json, and clear cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "jagro-loc-unit-"));
  try {
    assert.equal(readVisitAddress(dir), "");
    const saved = writeVisitAddress(dir, "  52.52000,   13.40500 \n");
    assert.equal(saved, "52.52000, 13.40500");
    assert.equal(readVisitAddress(dir), "52.52000, 13.40500");
    assert.ok(existsSync(join(dir, "location.json")));

    const cleared = writeVisitAddress(dir, "   ");
    assert.equal(cleared, "");
    assert.equal(existsSync(join(dir, "location.json")), false);
    assert.equal(readVisitAddress(dir), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PUT /visits/:id/location saves address, survives offline fill, and renders in header and checklist tab", async () => {
  const { server, baseUrl } = await startServer();
  const visitId = "loc-saved-visit";
  try {
    const createRes = await fetch(`${baseUrl}/visits?name=${visitId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(SAMPLE_CHECKLIST),
    });
    assert.equal(createRes.status, 201);

    const locRes = await fetch(`${baseUrl}/visits/${visitId}/location`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "  42 Sun Street,\nMunich  " }),
    });
    assert.equal(locRes.status, 200);
    assert.deepEqual(await locRes.json(), { address: "42 Sun Street, Munich" });

    const preFillHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.match(preFillHtml, /id="visit-address-header">42 Sun Street, Munich<\/p>/);

    const fillRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, {
      method: "POST",
      redirect: "manual",
    });
    assert.equal(fillRes.status, 303);

    const filled = JSON.parse(
      readFileSync(join(tmpDataDir, "visits", visitId, "filled.json"), "utf8"),
    ) as Filled;
    assert.equal(filled.address, "42 Sun Street, Munich");

    const html = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.match(html, /<h1>Location Test Visit<\/h1>\s*<p class="muted visit-address" id="visit-address-header">42 Sun Street, Munich<\/p>/);
    assert.match(
      html,
      /<section id="tab-checklist"[^>]*><p class="muted visit-address" id="visit-address-checklist"[^>]*>Visit location: <strong>42 Sun Street, Munich<\/strong><\/p>/,
    );

    const clearRes = await fetch(`${baseUrl}/visits/${visitId}/location`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "address=",
    });
    assert.equal(clearRes.status, 200);
    assert.deepEqual(await clearRes.json(), { address: "" });

    const afterClearHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.doesNotMatch(afterClearHtml, /visit-address-header/);
    assert.doesNotMatch(afterClearHtml, /visit-address-checklist/);
  } finally {
    server.close();
  }
});

test("visit without an address fills cleanly offline and shows no location element", async () => {
  const { server, baseUrl } = await startServer();
  const visitId = "loc-empty-visit";
  try {
    const createRes = await fetch(`${baseUrl}/visits?name=${visitId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(SAMPLE_CHECKLIST),
    });
    assert.equal(createRes.status, 201);

    const fillRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, {
      method: "POST",
      redirect: "manual",
    });
    assert.equal(fillRes.status, 303);

    const filled = JSON.parse(
      readFileSync(join(tmpDataDir, "visits", visitId, "filled.json"), "utf8"),
    ) as Filled;
    assert.equal(filled.address, undefined);

    const html = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.doesNotMatch(html, /id="visit-address-header"/);
    assert.doesNotMatch(html, /id="visit-address-checklist"/);
  } finally {
    server.close();
  }
});

test("/new renders optional location panel and geolocation script, and location route enforces demo/404 guards", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const newHtml = await (await fetch(`${baseUrl}/new`)).text();
    assert.match(newHtml, /id="location-panel"/);
    assert.match(newHtml, /<h2>Where is the visit\?<\/h2>/);
    assert.match(newHtml, /id="visit-address"/);
    assert.match(newHtml, /id="use-location-btn"/);
    assert.match(newHtml, /saveVisitLocation/);

    const missingRes = await fetch(`${baseUrl}/visits/no-such-visit-xyz/location`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "Berlin" }),
    });
    assert.equal(missingRes.status, 404);

    process.env.JAGRO_BROWSER_STATE = "1";
    try {
      const demoRes = await fetch(`${baseUrl}/visits/loc-empty-visit/location`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: "Berlin" }),
      });
      assert.equal(demoRes.status, 403);
    } finally {
      delete process.env.JAGRO_BROWSER_STATE;
    }
  } finally {
    server.close();
  }
});

test.after(() => {
  rmSync(tmpDataDir, { recursive: true, force: true });
});
