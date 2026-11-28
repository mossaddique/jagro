/** Unit tests for the code stages. Run with `npm test`. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { walk } from "../packages/pipeline/src/checklist.ts";
import { fill, loadConfig } from "../packages/pipeline/src/fill.ts";
import { flag } from "../packages/pipeline/src/flags.ts";
import { reconcile } from "../packages/pipeline/src/reconcile.ts";
import type { Checklist, Fact, Visit } from "../packages/pipeline/src/types.ts";

const V = "fixtures/visits/v01";
const radio = (id: string, title: string, opts: string[], cond?: unknown) => ({ id, type: "Radio", title, parts: opts.map((text, i) => ({ id: `p${i + 1}`, text })), ...(cond ? { conditionalAction: cond } : {}) });
const photoFact = (key: string, value: unknown, confidence = 0.9, ref = "a.jpg"): Fact => ({ key, value, confidence, hedged: false, source: "photo", evidence: { type: "photo", ref } });
const saidFact = (key: string, value: unknown, confidence = 0.9, hedged = false): Fact => ({ key, value, confidence, hedged, source: "transcript", evidence: { type: "transcript", segment: 0, timeSeconds: 1, quote: "x" } });
const visit = (checklist: Checklist, facts: Fact[]): Visit => ({ dir: ".", checklist, transcript: null, photos: [], facts });
const one = (items: unknown[]): Checklist => ({ blocks: [{ name: "B", segments: [{ name: "S", items: items as never }] }] });

test("a show condition hides an item until its part is filled", () => {
  const cond = { action: "show", condition: { type: "partFilled", filled: true, itemId: "a", partId: "p1" } };
  const list = one([radio("a", "A", ["Yes", "No"]), radio("b", "B", ["Yes", "No"], cond), { id: "t", type: "Title", title: "T" }]);
  const seenNo: string[] = [];
  walk(list, (item) => (seenNo.push(item.id), item.id === "a" ? ["p2"] : []));
  assert.deepEqual(seenNo, ["a"]);
  const seenYes: string[] = [];
  walk(list, (item) => (seenYes.push(item.id), item.id === "a" ? ["p1"] : []));
  assert.deepEqual(seenYes, ["a", "b"]);
});

test("a hide condition on a block hides everything inside it", () => {
  const list: Checklist = { blocks: [
    { name: "one", segments: [{ name: "s", items: [radio("a", "A", ["Yes", "No"]) as never] }] },
    { name: "two", conditionalAction: { action: "hide", condition: { type: "partFilled", filled: true, itemId: "a", partId: "p1" } }, segments: [{ name: "s", items: [radio("b", "B", ["Yes", "No"]) as never] }] },
  ] };
  const seen: string[] = [];
  walk(list, (item) => (seen.push(item.id), ["p1"]));
  assert.deepEqual(seen, ["a"]);
});

test("photo and statement that disagree make a conflict, with the photo value proposed", () => {
  const { mapping } = loadConfig();
  const list = one([radio("t", "Tile type", ["Beaver tail", "Pantile", "Other"])]);
  const { items } = reconcile(visit(list, [photoFact("roof_covering", "corrugated fibre cement sheets"), saidFact("roof_covering", "pantile")]), mapping);
  assert.equal(items.t.status, "conflict");
  assert.equal(items.t.value, "Other");
  assert.equal(items.t.evidence.length, 2);
});

test("a value that matches no option is never written", () => {
  const { mapping } = loadConfig();
  const list = one([radio("l", "Is the building listed?", ["Yes", "No"])]);
  const { items } = reconcile(visit(list, [saidFact("listed_building", "unknown")]), mapping);
  assert.equal(items.l.status, "needs human");
  assert.equal(items.l.value, null);
});

test("a single hedged or low-confidence source needs a person", () => {
  const { mapping } = loadConfig();
  const list = one([radio("l", "Is the building listed?", ["Yes", "No"])]);
  assert.equal(reconcile(visit(list, [saidFact("listed_building", false, 0.9, true)]), mapping).items.l.status, "needs human");
  assert.equal(reconcile(visit(list, [saidFact("listed_building", false, 0.4)]), mapping).items.l.status, "needs human");
  assert.equal(reconcile(visit(list, [saidFact("listed_building", false, 0.9)]), mapping).items.l.status, "filled");
});

test("no source means missing, never a guess", () => {
  const { mapping } = loadConfig();
  const { items } = reconcile(visit(one([radio("s", "Can scaffolding be put up?", ["Yes", "No"])]), []), mapping);
  assert.equal(items.s.status, "missing");
  assert.equal(items.s.evidence.length, 0);
});

test("the asbestos rule fires on a fibre cement roof and cites the photo", () => {
  const { rules } = loadConfig();
  const flags = flag(rules, { facts: [photoFact("roof_covering", "corrugated fibre cement", 0.9, "roof.jpg")], photos: [], items: {} });
  const asbestos = flags.find((f) => f.rule === "asbestos-roof");
  assert.ok(asbestos);
  assert.equal(asbestos.level, "high");
  assert.deepEqual(asbestos.evidence, [{ type: "photo", ref: "roof.jpg" }]);
});

test("the fixture visit fills with no outside call and every answer has evidence", async () => {
  const out = await fill(V, { offline: true });
  assert.equal(out.usage.model_calls + out.usage.search_calls, 0);
  for (const item of Object.values(out.items)) {
    if (item.status === "filled" || item.status === "conflict") assert.ok(item.evidence.length > 0, item.title);
  }
  assert.equal(out.items.roof_tile_type.status, "conflict");
  assert.equal(out.items.house_connection_photos.status, "missing");
});

test("a correction fills the item, cites the person, and leaves the asbestos flag", async () => {
  const out = await fill(V, { offline: true, overrides: { roof_tile_type: "Other" } });
  assert.equal(out.items.roof_tile_type.status, "filled");
  assert.ok(out.items.roof_tile_type.evidence.some((e) => e.type === "human"));
  assert.ok(out.flags.some((f) => f.rule === "asbestos-roof"));
});

test("unchecking heat pump hides the heat pump block", async () => {
  const out = await fill(V, { offline: true, overrides: { interests: ["PV"] } });
  assert.ok(!("hot_water" in out.items));
  assert.ok(!("hp_neighbour_distance" in out.items));
});

test("the overview counts come straight from the saved results", async () => {
  const { summarize } = await import("../packages/web/src/dashboard.ts");
  const a = await fill(V, { offline: true });
  const s = summarize([{ id: "a", filled: a }, { id: "b", filled: null }]);
  const items = a.order.map((k) => a.items[k]).filter((i) => i.type !== "Signature");
  assert.equal(s.filledVisits, 1);
  assert.equal(s.rows[0].state, "High flag");
  assert.equal(s.rows[1].state, "Not filled");
  assert.equal(s.waiting, items.filter((i) => i.status !== "filled").length);
  const c = s.rows[0].counts;
  assert.equal(c.filled + c.person + c.conflict + c.missing, items.length);
  assert.equal(s.sources.reduce((n, x) => n + x.count, 0), c.filled);
  assert.ok(s.flags.some((f) => f.topic === "asbestos" && f.level === "high"));
});
