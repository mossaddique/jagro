/** Unit tests for the web workspace and dashboard. Run with `npm test`. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../packages/pipeline/src/fill.ts";
import { reconcile } from "../packages/pipeline/src/reconcile.ts";
import type { Checklist, Filled, Visit } from "../packages/pipeline/src/types.ts";
import { summarize, type VisitRecord } from "../packages/web/src/dashboard.ts";
import { handle } from "../packages/web/src/server.ts";

test("/results page renders evaluation report summary", async () => {
  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      res.statusCode = 500;
      res.end(err.message);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/results`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /<h1>Evaluation results<\/h1>/);
    assert.match(body, /evals\/visits/);
    assert.match(body, />40</); // 40 correct answers
    assert.match(body, />12</); // 12 flags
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
