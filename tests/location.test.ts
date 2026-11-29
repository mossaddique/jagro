/** Unit and HTTP tests for optional visit location intake and map integration. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Checklist, Filled } from "../packages/pipeline/src/types.ts";
import {
  getMapsRuntimeConfig,
  normalizeVisitAddress,
  readVisitAddress,
  readVisitLocation,
  resetMapsConfigCache,
  writeVisitAddress,
  writeVisitLocation,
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

test("writeVisitAddress, writeVisitLocation, and readVisitLocation persist, validate coords, sync filled.json, and clear cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "jagro-loc-unit-"));
  try {
    assert.equal(readVisitAddress(dir), "");
    assert.equal(readVisitLocation(dir), null);
    const saved = writeVisitAddress(dir, "  52.52000,   13.40500 \n");
    assert.equal(saved, "52.52000, 13.40500");
    assert.equal(readVisitAddress(dir), "52.52000, 13.40500");
    assert.ok(existsSync(join(dir, "location.json")));

    const withCoords = writeVisitLocation(dir, {
      address: "Alexanderplatz, Berlin",
      lat: 52.5219,
      lng: 13.4132,
    });
    assert.deepEqual(withCoords, { address: "Alexanderplatz, Berlin", lat: 52.5219, lng: 13.4132 });
    assert.deepEqual(readVisitLocation(dir), { address: "Alexanderplatz, Berlin", lat: 52.5219, lng: 13.4132 });

    const invalidCoords = writeVisitLocation(dir, {
      address: "Berlin",
      lat: 999,
      lng: -999,
    });
    assert.deepEqual(invalidCoords, { address: "Berlin" });

    const cleared = writeVisitAddress(dir, "   ");
    assert.equal(cleared, "");
    assert.equal(existsSync(join(dir, "location.json")), false);
    assert.equal(readVisitAddress(dir), "");
    assert.equal(readVisitLocation(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CSP header allows Google Maps hosts", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const res = await fetch(`${baseUrl}/new`);
    assert.equal(res.status, 200);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /https:\/\/maps\.googleapis\.com/);
    assert.match(csp, /https:\/\/maps\.google\.com/);
    assert.match(csp, /https:\/\/www\.google\.com/);
    assert.match(csp, /https:\/\/places\.googleapis\.com/);
    assert.match(csp, /https:\/\/maps\.gstatic\.com/);
  } finally {
    server.close();
  }
});

test("PUT /visits/:id/location saves address, survives offline fill, and renders map embed in header and checklist tab", async () => {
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
    assert.match(preFillHtml, /id="visit-address-header"[^>]*>42 Sun Street, Munich<\/p>/);
    assert.match(preFillHtml, /class="visit-map-iframe"[^>]*src="https:\/\/maps\.google\.com\/maps\?q=42%20Sun%20Street%2C%20Munich&amp;z=15&amp;output=embed"/);

    const fillRes = await fetch(`${baseUrl}/visits/${visitId}/fill`, {
      method: "POST",
      redirect: "manual",
    });
    assert.equal(fillRes.status, 303);

    const filled = JSON.parse(
      readFileSync(join(tmpDataDir, "visits", visitId, "filled.json"), "utf8"),
    ) as Filled;
    assert.equal(filled.address, "42 Sun Street, Munich");
    assert.deepEqual(filled.location, { address: "42 Sun Street, Munich" });

    const html = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.match(
      html,
      /<h1>Location Test Visit<\/h1>\s*<div class="visit-location-row" id="visit-address-block"[^>]*><p class="muted visit-address" id="visit-address-header"[^>]*>42 Sun Street, Munich<\/p><iframe class="visit-map-iframe"/,
    );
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
    assert.doesNotMatch(afterClearHtml, /visit-map-iframe/);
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
    assert.equal(filled.location, undefined);

    const html = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.doesNotMatch(html, /id="visit-address-header"/);
    assert.doesNotMatch(html, /id="visit-address-checklist"/);
  } finally {
    server.close();
  }
});

test("/new renders optional location panel, keyless map embed fallback, and location route enforces demo/404 guards", async () => {
  const { server, baseUrl } = await startServer();
  try {
    const newHtml = await (await fetch(`${baseUrl}/new`)).text();
    assert.match(newHtml, /id="location-panel"/);
    assert.match(newHtml, /<h2>Where is the visit\?<\/h2>/);
    assert.match(newHtml, /id="visit-address"/);
    assert.match(newHtml, /id="use-location-btn"/);
    assert.match(newHtml, /id="visit-map-wrap"/);
    assert.match(newHtml, /id="visit-map-iframe"/);
    assert.match(newHtml, /maps\.google\.com\/maps\?q=/);
    assert.match(newHtml, /saveVisitLocation/);
    assert.doesNotMatch(newHtml, /maps\.googleapis\.com\/maps\/api\/js/);
    assert.doesNotMatch(newHtml, /<gmp-map/);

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

test("server-side probe with mocked enabled APIs injects gmp-map, caches probe, and persists { address, lat, lng }", async () => {
  let probeHits = 0;
  const mockApi = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/geocode") {
      probeHits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        status: "OK",
        results: [{ formatted_address: "Alexanderplatz 1, 10178 Berlin, Germany" }],
      }));
      return;
    }
    if (u.pathname === "/places") {
      probeHits++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        suggestions: [{ placePrediction: { placeId: "pid_1", text: { text: "Alexanderplatz, Berlin" } } }],
      }));
      return;
    }
    if (u.pathname === "/maps-js") {
      probeHits++;
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end("window.google = window.google || {};");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mockApi.listen(0, "127.0.0.1", resolve));
  const mockPort = (mockApi.address() as { port: number }).port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const { server, baseUrl } = await startServer();
  const prevOffline = process.env.JAGRO_OFFLINE;
  try {
    delete process.env.JAGRO_OFFLINE;
    process.env.JAGRO_MAPS_PROBE_TEST = "1";
    process.env.GOOGLE_MAPS_API_KEY = "mock-maps-config-value";
    process.env.JAGRO_MAPS_GEOCODE_URL = `${mockBase}/geocode`;
    process.env.JAGRO_MAPS_PLACES_URL = `${mockBase}/places`;
    process.env.JAGRO_MAPS_JS_URL = `${mockBase}/maps-js`;
    resetMapsConfigCache();

    const cfg = await getMapsRuntimeConfig();
    assert.equal(cfg.mapsJsEnabled, true);
    assert.equal(cfg.placesEnabled, true);
    assert.equal(cfg.geocodingEnabled, true);
    assert.equal(probeHits, 3);

    const newHtml = await (await fetch(`${baseUrl}/new`)).text();
    assert.match(newHtml, /libraries=maps,marker,places/);
    assert.match(newHtml, /<gmp-map[^>]*map-id="DEMO_MAP_ID"/);
    assert.match(newHtml, /<gmp-advanced-marker/);
    assert.match(newHtml, /id="address-suggestions"/);
    assert.equal(probeHits, 3);

    const acRes = await fetch(`${baseUrl}/maps-assist/autocomplete?q=Alexander`);
    assert.equal(acRes.status, 200);
    assert.deepEqual(await acRes.json(), {
      suggestions: [{ placeId: "pid_1", text: "Alexanderplatz, Berlin" }],
    });

    const revRes = await fetch(`${baseUrl}/maps-assist/reverse?lat=52.5219&lng=13.4132`);
    assert.equal(revRes.status, 200);
    assert.deepEqual(await revRes.json(), {
      address: "Alexanderplatz 1, 10178 Berlin, Germany",
      lat: 52.5219,
      lng: 13.4132,
    });

    const visitId = "loc-maps-enabled";
    const createRes = await fetch(`${baseUrl}/visits?name=${visitId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(SAMPLE_CHECKLIST),
    });
    assert.equal(createRes.status, 201);

    const putRes = await fetch(`${baseUrl}/visits/${visitId}/location`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "Alexanderplatz, Berlin", lat: 52.5219, lng: 13.4132 }),
    });
    assert.equal(putRes.status, 200);
    assert.deepEqual(await putRes.json(), {
      address: "Alexanderplatz, Berlin",
      lat: 52.5219,
      lng: 13.4132,
    });

    const visitHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.match(visitHtml, /<gmp-map[^>]*map-id="DEMO_MAP_ID"/);
    assert.match(visitHtml, /center="52\.5219,13\.4132"/);
    assert.match(visitHtml, /<gmp-advanced-marker[^>]*position="52\.5219,13\.4132"/);
    assert.match(visitHtml, /libraries=maps,marker,places/);
  } finally {
    server.close();
    mockApi.close();
    if (prevOffline !== undefined) process.env.JAGRO_OFFLINE = prevOffline;
    delete process.env.JAGRO_MAPS_PROBE_TEST;
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.JAGRO_MAPS_GEOCODE_URL;
    delete process.env.JAGRO_MAPS_PLACES_URL;
    delete process.env.JAGRO_MAPS_JS_URL;
    resetMapsConfigCache();
  }
});

test("when key APIs fail or are restricted, probe disables Maps JS and renders keyless embed fallback with zero error", async () => {
  const mockApi = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/geocode") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "REQUEST_DENIED", error_message: "The provided API key is invalid." }));
      return;
    }
    if (u.pathname === "/places") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: 401, status: "UNAUTHENTICATED" } }));
      return;
    }
    if (u.pathname === "/maps-js") {
      res.writeHead(200, { "content-type": "application/javascript" });
      res.end("console.error('InvalidKeyMapError');");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => mockApi.listen(0, "127.0.0.1", resolve));
  const mockPort = (mockApi.address() as { port: number }).port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const { server, baseUrl } = await startServer();
  const prevOffline = process.env.JAGRO_OFFLINE;
  try {
    delete process.env.JAGRO_OFFLINE;
    process.env.JAGRO_MAPS_PROBE_TEST = "1";
    process.env.GOOGLE_MAPS_API_KEY = "mock-restricted-config-value";
    process.env.JAGRO_MAPS_GEOCODE_URL = `${mockBase}/geocode`;
    process.env.JAGRO_MAPS_PLACES_URL = `${mockBase}/places`;
    process.env.JAGRO_MAPS_JS_URL = `${mockBase}/maps-js`;
    resetMapsConfigCache();

    const cfg = await getMapsRuntimeConfig();
    assert.deepEqual(cfg, {
      mapsJsEnabled: false,
      placesEnabled: false,
      geocodingEnabled: false,
      apiKey: "",
    });

    const newHtml = await (await fetch(`${baseUrl}/new`)).text();
    assert.match(newHtml, /id="visit-address"/);
    assert.match(newHtml, /id="visit-map-iframe"/);
    assert.match(newHtml, /maps\.google\.com\/maps\?q=/);
    assert.doesNotMatch(newHtml, /maps\.googleapis\.com\/maps\/api\/js/);
    assert.doesNotMatch(newHtml, /<gmp-map/);
    assert.doesNotMatch(newHtml, /InvalidKeyMapError|REQUEST_DENIED|UNAUTHENTICATED/);

    const acRes = await fetch(`${baseUrl}/maps-assist/autocomplete?q=Berlin`);
    assert.deepEqual(await acRes.json(), { suggestions: [] });

    const revRes = await fetch(`${baseUrl}/maps-assist/reverse?lat=52.52&lng=13.41`);
    assert.deepEqual(await revRes.json(), { address: null });

    const visitId = "loc-fallback-visit";
    const createRes = await fetch(`${baseUrl}/visits?name=${visitId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(SAMPLE_CHECKLIST),
    });
    assert.equal(createRes.status, 201);

    await fetch(`${baseUrl}/visits/${visitId}/location`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: "Alexanderplatz Berlin", lat: 52.5219, lng: 13.4132 }),
    });

    const visitHtml = await (await fetch(`${baseUrl}/visits/${visitId}`)).text();
    assert.match(visitHtml, /id="visit-address-header"[^>]*>Alexanderplatz Berlin<\/p>/);
    assert.match(visitHtml, /class="visit-map-iframe"[^>]*src="https:\/\/maps\.google\.com\/maps\?q=52\.521900%2C13\.413200&amp;z=15&amp;output=embed"/);
    assert.doesNotMatch(visitHtml, /<gmp-map/);
    assert.doesNotMatch(visitHtml, /InvalidKeyMapError|REQUEST_DENIED|UNAUTHENTICATED/);
  } finally {
    server.close();
    mockApi.close();
    if (prevOffline !== undefined) process.env.JAGRO_OFFLINE = prevOffline;
    delete process.env.JAGRO_MAPS_PROBE_TEST;
    delete process.env.GOOGLE_MAPS_API_KEY;
    delete process.env.JAGRO_MAPS_GEOCODE_URL;
    delete process.env.JAGRO_MAPS_PLACES_URL;
    delete process.env.JAGRO_MAPS_JS_URL;
    resetMapsConfigCache();
  }
});

test.after(() => {
  rmSync(tmpDataDir, { recursive: true, force: true });
});
