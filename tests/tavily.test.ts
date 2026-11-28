/**
 * Stand-in HTTP server tests for Tavily rule-source lookup.
 * Tests request headers/body, caching, daily cap, offline/empty-key disabled behavior,
 * and rule-source lookup against a local HTTP stand-in server.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { countSearchCall, getUsage, lookupRuleSource, resetUsage, tavilyStatus } from "../packages/providers/src/index.ts";
import { updateRuleSources } from "../packages/cli/src/ruleSources.ts";

let server: Server;
let serverPort = 0;
let tempDir = "";
const recordedRequests: Array<{ method?: string; url?: string; headers: Record<string, string | string[] | undefined>; body: unknown }> = [];

const origEnv = { ...process.env };

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "jagro-tavily-test-"));

  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      let parsed: unknown = {};
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = body;
      }
      recordedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: parsed,
      });

      const q = typeof parsed === "object" && parsed !== null ? (parsed as { query?: string }).query || "" : "";
      const reply = {
        query: q,
        results: [
          {
            title: "TRGS 519 Asbest Technische Regeln",
            url: "https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519",
            content: "Offizielle Technische Regeln fuer Arbeitsstaetten und Gefahrstoffe TRGS 519.",
          },
          {
            title: "VDE-AR-N 4100 Anwendungsregel",
            url: "https://www.vde.com/de/fnn/themen/tar/tar-niederspannung/vde-ar-n-4100",
            content: "Technische Anschlussregeln Niederspannung.",
          },
        ],
      };

      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  serverPort = (server.address() as { port: number }).port;
});

after(() => {
  server.close();
  rmSync(tempDir, { recursive: true, force: true });
  process.env = { ...origEnv };
});

test("offline and empty-key disabled behavior", async () => {
  resetUsage();
  process.env.TAVILY_API_KEY = "";
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${serverPort}`;

  const status = tavilyStatus();
  assert.equal(status.ok, false);
  if (!status.ok) {
    assert.match(status.reason, /No TAVILY_API_KEY/);
  }

  const cacheDir = join(tempDir, "offline-cache");
  const res = await lookupRuleSource("TRGS 519 Asbest", cacheDir);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.match(res.reason, /No TAVILY_API_KEY/);
  }

  assert.equal(getUsage().search_calls, 0);
  assert.equal(recordedRequests.length, 0);
});

test("request headers and body sent to stand-in server", async () => {
  resetUsage();
  process.env.TAVILY_API_KEY = "test-secret-key-12345";
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${serverPort}`;

  const initialRequests = recordedRequests.length;
  const cacheDir = join(tempDir, "request-test-cache");
  const query = "TRGS 519 Asbest Dach BAuA";

  const res = await lookupRuleSource(query, cacheDir);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.url, "https://www.baua.de/DE/Angebote/Regelwerk/TRGS/TRGS-519");
    assert.equal(res.results.length, 2);
  }

  assert.equal(recordedRequests.length, initialRequests + 1);
  const req = recordedRequests[recordedRequests.length - 1];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/search");
  assert.equal(req.headers["authorization"], "Bearer test-secret-key-12345");
  assert.equal(req.headers["content-type"], "application/json");

  const reqBody = req.body as { query?: string; search_depth?: string; max_results?: number };
  assert.equal(reqBody.query, query);
  assert.equal(reqBody.search_depth, "basic");
  assert.equal(reqBody.max_results, 3);

  assert.equal(getUsage().search_calls, 1);
});

test("caching returns saved result on duplicate query without network call", async () => {
  resetUsage();
  process.env.TAVILY_API_KEY = "test-secret-key-12345";
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${serverPort}`;

  const cacheDir = join(tempDir, "cache-test-cache");
  const query = "VDE-AR-N 4100 TAB";

  const first = await lookupRuleSource(query, cacheDir);
  assert.equal(first.ok, true);
  const requestsAfterFirst = recordedRequests.length;
  const searchCallsAfterFirst = getUsage().search_calls;
  const cacheHitsBefore = getUsage().cache_hits;

  // Second call with identical query and cacheDir
  const second = await lookupRuleSource(query, cacheDir);
  assert.equal(second.ok, true);
  if (first.ok && second.ok) {
    assert.equal(second.url, first.url);
  }

  // No additional network request sent
  assert.equal(recordedRequests.length, requestsAfterFirst);
  assert.equal(getUsage().search_calls, searchCallsAfterFirst);
  assert.equal(getUsage().cache_hits, cacheHitsBefore + 1);
});

test("daily cap stops calls when search call limit is reached", async () => {
  resetUsage();
  process.env.TAVILY_API_KEY = "test-secret-key-12345";
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${serverPort}`;

  // Simulate reaching the cap (30 calls)
  countSearchCall(30);
  assert.equal(getUsage().search_calls, 30);

  const reqCountBefore = recordedRequests.length;
  const cacheDir = join(tempDir, "cap-test-cache");
  const res = await lookupRuleSource("Uncached query beyond cap", cacheDir);

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.match(res.reason, /Cap of 30 search calls per day reached/);
  }

  // Stand-in server was not contacted
  assert.equal(recordedRequests.length, reqCountBefore);
  assert.equal(getUsage().search_calls, 30);
});

test("rule-source lookup updates unverified rules in rules.json", async () => {
  resetUsage();
  process.env.TAVILY_API_KEY = "test-secret-key-12345";
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${serverPort}`;

  const mockRules = {
    rules: [
      {
        id: "asbestos-roof",
        level: "high",
        topic: "asbestos",
        when: { fact: "roof_covering", contains: ["fibre cement"] },
        text: "The roof looks like fibre cement.",
        source: "Reonic track brief, domain tips",
      },
      {
        id: "old-meter-cabinet",
        level: "high",
        topic: "meter cabinet",
        when: { fact: "meter_cabinet_outdated", equals: true },
        text: "The meter cabinet looks outdated.",
        source: "https://already-verified.example.com/vde-guide",
      },
    ],
  };

  const rulesFile = join(tempDir, "test-rules.json");
  writeFileSync(rulesFile, JSON.stringify(mockRules, null, 2), "utf8");

  const cacheDir = join(tempDir, "rule-sources-cache");
  const result = await updateRuleSources(rulesFile, cacheDir);

  assert.equal(result.total, 2);
  assert.equal(result.updated, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.errors.length, 0);

  const updatedRules = JSON.parse(readFileSync(rulesFile, "utf8")) as typeof mockRules;
  const rule1 = updatedRules.rules.find((r) => r.id === "asbestos-roof");
  const rule2 = updatedRules.rules.find((r) => r.id === "old-meter-cabinet");

  assert.ok(rule1);
  assert.ok(rule2);

  // Rule 1 was updated with verified https URL
  assert.match(rule1.source, /^https:\/\//);
  // Rule 2 kept its original https URL
  assert.equal(rule2.source, "https://already-verified.example.com/vde-guide");

  // Other fields remain unchanged
  assert.equal(rule1.level, "high");
  assert.equal(rule1.topic, "asbestos");
  assert.equal(rule1.text, "The roof looks like fibre cement.");
  assert.deepEqual(rule1.when, { fact: "roof_covering", contains: ["fibre cement"] });
});
