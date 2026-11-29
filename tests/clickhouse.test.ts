/**
 * Tests ClickHouse persistence and queries against a stand-in HTTP server.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { Score } from "../packages/pipeline/src/score.ts";
import type { Filled } from "../packages/pipeline/src/types.ts";
import {
  clickhouseStatus,
  ensureClickHouseTables,
  escapeSql,
  loadOpenCausesFromClickHouse,
  loadVisitsFromClickHouse,
  normalizeClickHouseUrl,
  queryClickHouse,
  saveEvalToClickHouse,
  saveVisitToClickHouse,
} from "../packages/providers/src/clickhouse.ts";

let server: Server;
let serverPort = 0;
const recordedRequests: { url: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let nextResponse: { status: number; body: string } | null = null;

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      recordedRequests.push({
        url: req.url || "/",
        headers: req.headers,
        body,
      });
      if (nextResponse) {
        res.writeHead(nextResponse.status, { "content-type": "text/plain" }).end(nextResponse.body);
        nextResponse = null;
      } else {
        res.writeHead(200, { "content-type": "text/plain" }).end("ok\n");
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverPort = (server.address() as { port: number }).port;
});

after(() => {
  server.close();
});

beforeEach(() => {
  recordedRequests.length = 0;
  nextResponse = null;
  process.env.CLICKHOUSE_URL = `http://127.0.0.1:${serverPort}`;
  process.env.CLICKHOUSE_USER = "test-user";
  process.env.CLICKHOUSE_PASSWORD = "test-password";
});

const sampleFilled: Filled = {
  visit: "v01",
  checklist: "Heat pump inspection",
  items: {
    tile_type: {
      title: "Tile type",
      type: "Radio",
      value: "Pantile",
      status: "filled",
      evidence: [{ type: "photo", ref: "roof.jpg" }],
      confidence: 0.95,
    },
    meter_photo: {
      title: "Meter cabinet photo",
      type: "Image",
      value: "meter.jpg",
      status: "filled",
      evidence: [{ type: "photo", ref: "meter.jpg" }],
      confidence: 0.9,
    },
    notes: {
      title: "Notes",
      type: "Freetext",
      value: null,
      status: "missing",
      evidence: [],
    },
  },
  order: ["tile_type", "meter_photo", "notes"],
  flags: [
    {
      level: "high",
      topic: "asbestos",
      text: "Fibre cement roof detected",
      evidence: [{ type: "photo", ref: "roof.jpg" }],
      rule: "asbestos",
    },
  ],
  overrides: {},
  stages: {},
  usage: {
    model_calls: 3,
    search_calls: 0,
    cache_hits: 1,
  },
};

const sampleScore: Score = {
  visits: 1,
  items: 10,
  correct_value: 9,
  correct_status: 9,
  conflicts_planted: 1,
  conflicts_found: 1,
  flags_expected: 1,
  flags_found: 1,
  flags_extra: 0,
  filled_without_evidence: 0,
  model_calls: 3,
  failures: [],
};

test("port 8443 normalization handles omitted or present ports", () => {
  assert.equal(
    normalizeClickHouseUrl("https://my-service.clickhouse.cloud"),
    "https://my-service.clickhouse.cloud:8443"
  );
  assert.equal(
    normalizeClickHouseUrl("https://my-service.clickhouse.cloud:8443"),
    "https://my-service.clickhouse.cloud:8443"
  );
  assert.equal(
    normalizeClickHouseUrl("my-service.clickhouse.cloud"),
    "https://my-service.clickhouse.cloud:8443"
  );
  assert.equal(
    normalizeClickHouseUrl("my-service.clickhouse.cloud:8443"),
    "https://my-service.clickhouse.cloud:8443"
  );
  assert.equal(
    normalizeClickHouseUrl("http://127.0.0.1:54321"),
    "http://127.0.0.1:54321"
  );
});

test("clickhouseStatus returns credentials when configured", () => {
  process.env.CLICKHOUSE_URL = "https://play.clickhouse.com";
  process.env.CLICKHOUSE_USER = "explorer";
  process.env.CLICKHOUSE_PASSWORD = "secret";

  const st = clickhouseStatus();
  assert.equal(st.ok, true);
  if (st.ok) {
    assert.equal(st.url, "https://play.clickhouse.com:8443");
    assert.equal(st.user, "explorer");
    assert.equal(st.password, "secret");
  }
});

test("query sends correct headers and plain SQL body", async () => {
  const reply = await queryClickHouse("SELECT 1");
  assert.equal(reply, "ok\n");
  assert.equal(recordedRequests.length, 1);
  const req = recordedRequests[0];
  assert.equal(req.headers["x-clickhouse-user"], "test-user");
  assert.equal(req.headers["x-clickhouse-key"], "test-password");
  assert.equal(req.body, "SELECT 1");
});

test("ensureClickHouseTables sends CREATE TABLE queries for visits and evals", async () => {
  await ensureClickHouseTables();
  assert.equal(recordedRequests.length, 3);

  const visitsSql = recordedRequests[0].body;
  assert.match(visitsSql, /CREATE TABLE IF NOT EXISTS jagro_visits/);
  assert.match(visitsSql, /visit_id String/);
  assert.match(visitsSql, /visit_date Date/);
  assert.match(visitsSql, /checklist String/);
  assert.match(visitsSql, /state String/);
  assert.match(visitsSql, /filled_count UInt32/);
  assert.match(visitsSql, /person_count UInt32/);
  assert.match(visitsSql, /conflict_count UInt32/);
  assert.match(visitsSql, /missing_count UInt32/);
  assert.match(visitsSql, /high_flags UInt32/);
  assert.match(visitsSql, /model_calls UInt32/);
  assert.match(visitsSql, /filled_json String/);
  assert.match(visitsSql, /updated_at DateTime DEFAULT now\(\)/);
  assert.match(visitsSql, /ReplacingMergeTree\(updated_at\)/);
  assert.match(visitsSql, /ORDER BY \(visit_date, visit_id\)/);

  const evalsSql = recordedRequests[1].body;
  assert.match(evalsSql, /CREATE TABLE IF NOT EXISTS jagro_evals/);
  assert.match(evalsSql, /run_at DateTime DEFAULT now\(\)/);
  assert.match(evalsSql, /report_json String/);
  assert.match(evalsSql, /MergeTree\(\)/);
  assert.match(evalsSql, /ORDER BY run_at/);
});

test("saveVisitToClickHouse sends INSERT with computed state, counts and escaped JSON", async () => {
  await saveVisitToClickHouse("v01", "2026-11-28", sampleFilled);
  assert.equal(recordedRequests.length, 1);
  const sql = recordedRequests[0].body;
  assert.match(sql, /^INSERT INTO jagro_visits/);
  assert.match(sql, /'v01'/);
  assert.match(sql, /'2026-11-28'/);
  assert.match(sql, /'Heat pump inspection'/);
  assert.match(sql, /'High flag'/);
  assert.match(sql, /3/);
});

test("saveEvalToClickHouse sends INSERT with escaped report JSON", async () => {
  await saveEvalToClickHouse(sampleScore);
  assert.equal(recordedRequests.length, 1);
  const sql = recordedRequests[0].body;
  assert.match(sql, /^INSERT INTO jagro_evals \(report_json\) VALUES \('/);
  assert.match(sql, /correct_value/);
});

test("loadVisitsFromClickHouse with date range uses FINAL and WHERE filter", async () => {
  nextResponse = {
    status: 200,
    body: `${JSON.stringify({
      visit_id: "v01",
      visit_date: "2026-11-28",
      filled_json: JSON.stringify(sampleFilled),
    })}\n`,
  };

  const visits = await loadVisitsFromClickHouse({ from: "2026-11-01", to: "2026-11-30" });
  assert.equal(recordedRequests.length, 1);
  const sql = recordedRequests[0].body;
  assert.match(sql, /FROM jagro_visits FINAL/);
  assert.match(sql, /visit_date >= '2026-11-01'/);
  assert.match(sql, /visit_date <= '2026-11-30'/);
  assert.match(sql, /ORDER BY visit_date, visit_id FORMAT JSONEachRow/);

  assert.equal(visits.length, 1);
  assert.equal(visits[0].id, "v01");
  assert.equal(visits[0].date, "2026-11-28");
  assert.equal(visits[0].filled.checklist, "Heat pump inspection");
});

test("loadVisitsFromClickHouse without filter omits WHERE clause", async () => {
  nextResponse = { status: 200, body: "" };
  const visits = await loadVisitsFromClickHouse();
  assert.equal(recordedRequests.length, 1);
  const sql = recordedRequests[0].body;
  assert.match(sql, /FROM jagro_visits FINAL ORDER BY visit_date, visit_id FORMAT JSONEachRow/);
  assert.equal(sql.includes("WHERE"), false);
  assert.deepEqual(visits, []);
});

test("escapeSql escapes special characters safely", () => {
  const input = "test 'quoted' and \\backslash\\ with \n newline and \t tab and \0 null";
  const escaped = escapeSql(input);
  assert.equal(escaped, "test \\'quoted\\' and \\\\backslash\\\\ with \\n newline and \\t tab and \\0 null");
});

test("offline mode when CLICKHOUSE_URL is empty makes no calls", async () => {
  process.env.CLICKHOUSE_URL = "";

  const st = clickhouseStatus();
  assert.equal(st.ok, false);

  await ensureClickHouseTables();
  await saveVisitToClickHouse("v01", "2026-11-28", sampleFilled);
  await saveEvalToClickHouse(sampleScore);
  const visits = await loadVisitsFromClickHouse();

  assert.deepEqual(visits, []);
  assert.equal(recordedRequests.length, 0);
});

test("ensureClickHouseTables sends CREATE TABLE query for jagro_item_events", async () => {
  await ensureClickHouseTables();
  assert.equal(recordedRequests.length, 3);
  const eventsSql = recordedRequests[2].body;
  assert.match(eventsSql, /CREATE TABLE IF NOT EXISTS jagro_item_events/);
  assert.match(eventsSql, /event_type String/);
});

test("queryClickHouse retries on timeout or 502", async () => {
  nextResponse = { status: 502, body: "Bad Gateway" };
  const p = queryClickHouse("SELECT 1");
  // wait for it to hit
  await new Promise(r => setTimeout(r, 50));
  // it should retry, clear the response so it gets 200
  nextResponse = null;
  const res = await p;
  assert.equal(res, "ok\n");
});

test("loadOpenCausesFromClickHouse deduplicates per visit and never returns openCount > totalCount", async () => {
  nextResponse = {
    status: 200,
    body: `${JSON.stringify({ item_id: "i1", label: "Scaffolding?", openCount: 7, totalCount: 6 })}\n`,
  };
  const rows = await loadOpenCausesFromClickHouse();
  const sql = recordedRequests[recordedRequests.length - 1]?.body ?? "";
  assert.match(sql, /argMax\(was_open, ts\)/);
  assert.match(sql, /GROUP BY visit_id, item_id/);
  assert.equal(rows[0].totalCount, 6);
  assert.ok(rows[0].openCount <= rows[0].totalCount);
});
