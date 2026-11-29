/** Unit tests for the code stages. Run with `npm test`. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { walk } from "../packages/pipeline/src/checklist.ts";
import { fill, loadConfig } from "../packages/pipeline/src/fill.ts";
import { flag } from "../packages/pipeline/src/flags.ts";
import { isGeneralContainedInSpecific, reconcile } from "../packages/pipeline/src/reconcile.ts";
import { applyVerifyChecks } from "../packages/pipeline/src/stages.ts";
import type { Checklist, Fact, FilledItem, Visit } from "../packages/pipeline/src/types.ts";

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

test("profiled concrete roof tiles normalise to Frankfurt pan tile and do not conflict", () => {
  const { mapping } = loadConfig();
  const list = one([radio("t", "Tile type", ["Beaver tail", "Pantile", "Frankfurt pan tile", "Other"])]);
  const { items } = reconcile(visit(list, [
    photoFact("roof_covering", "profiled concrete roof tiles", 0.9, "tile.jpg"),
    saidFact("roof_covering", "concrete Frankfurt pan tiles", 0.95),
  ]), mapping);
  assert.equal(items.t.status, "filled");
  assert.equal(items.t.value, "Frankfurt pan tile");
  assert.equal(items.t.evidence.length, 2);
});

test("one photo with both screw fuses and circuit breakers fires outdated once and agrees with old cabinet", () => {
  const { mapping } = loadConfig();
  const list = one([radio("m", "Meter cabinet replacement", ["Yes", "No"])]);
  const { items } = reconcile(visit(list, [
    photoFact("fuse_type", "screw fuses and circuit breakers", 0.95, "cabinet.jpg"),
    saidFact("meter_cabinet_state", "old", 0.95),
  ]), mapping);
  assert.equal(items.m.status, "filled");
  assert.equal(items.m.value, "Yes");
});

test("conflict flag text does not say owner and separates photo-only conflicts", () => {
  const { rules } = loadConfig();
  const mixed = flag(rules, {
    facts: [],
    photos: [],
    items: {
      p: { title: "Roof pitch", type: "Freetext", value: "28 degrees", status: "conflict", evidence: [{ type: "photo", ref: "r.jpg" }, { type: "transcript", segment: 1, timeSeconds: 5, quote: "28" }] },
    },
  });
  const conflictFlag = mixed.find((f) => f.rule === "statement-contradicted")!;
  assert.ok(conflictFlag);
  assert.doesNotMatch(conflictFlag.text, /the owner/i);
  assert.match(conflictFlag.text, /what was said in the conversation/i);
  const photoOnly = flag(rules, {
    facts: [],
    photos: [],
    items: {
      t: { title: "Tile type", type: "Radio", value: "Pantile", status: "conflict", evidence: [{ type: "photo", ref: "a.jpg" }, { type: "photo", ref: "b.jpg" }] },
    },
  }).find((f) => f.rule === "statement-contradicted")!;
  assert.match(photoOnly.text, /The photos disagree/);
});

test("numeric freetext facts beyond tolerance make a single-value conflict instead of joining values", () => {
  const { mapping } = loadConfig();
  const list = one([{ id: "rp", type: "Freetext", title: "Roof pitch" }]);
  const { items } = reconcile(visit(list, [
    photoFact("roof_pitch", "45 degrees", 0.6, "roof.jpg"),
    saidFact("roof_pitch", "28 degrees", 0.95),
  ]), mapping);
  assert.equal(items.rp.status, "conflict");
  assert.equal(items.rp.value, "28 degrees");
  assert.equal(items.rp.evidence.length, 2);
});

test("topic notes route only to the matching free-text field and leave other note fields missing", () => {
  const { mapping } = loadConfig();
  const list = one([
    { id: "w", type: "Freetext", title: "Other customer wishes" },
    { id: "b", type: "Freetext", title: "More information about the building" },
    { id: "hw", type: "Freetext", title: "More information about the hot water" },
  ]);
  const { items } = reconcile(visit(list, [
    saidFact("note", "The exterior walls are uninsulated.", 0.9),
    saidFact("note", "The customer does not want a wallbox right now.", 0.9),
  ]), mapping);
  assert.equal(items.b.status, "filled");
  assert.match(String(items.b.value), /exterior walls/);
  assert.doesNotMatch(String(items.b.value), /wallbox/);
  assert.equal(items.w.status, "filled");
  assert.match(String(items.w.value), /wallbox/);
  assert.equal(items.hw.status, "missing");
  assert.equal(items.hw.value, null);
});

test("readable meter slot requires meter_number or meter_reading_kwh observation to become filled", () => {
  const { mapping } = loadConfig();
  const list = one([{
    id: "m180",
    type: "Image",
    title: "Photo of meter 1.8.0 (readable meter number and reading)",
    parts: [{ id: "p1", title: "Meter 1.8.0 (readable meter number and reading)" }],
  }]);
  const withoutReading = reconcile({
    dir: ".",
    checklist: list,
    transcript: null,
    photos: [{ file: "cab.jpg", obs: { category: "meter_cabinet", observations: [{ fact: "cabinet_backing", value: "wooden board", confidence: 0.9 }], quality: { blur: false, usable: true } } }],
    facts: [],
  }, mapping);
  assert.equal(withoutReading.items.m180.status, "needs human");
  const withReading = reconcile({
    dir: ".",
    checklist: list,
    transcript: null,
    photos: [{ file: "cab.jpg", obs: { category: "meter_cabinet", observations: [{ fact: "meter_reading_kwh", value: "48312.7", confidence: 0.98 }], quality: { blur: false, usable: true } } }],
    facts: [],
  }, mapping);
  assert.equal(withReading.items.m180.status, "filled");
});

test("applyVerifyChecks downgrades filled answers on not_supported or cannot_tell while preserving conflicts", () => {
  const mkItem = (id: string, status: FilledItem["status"], value: unknown): FilledItem => ({
    id,
    title: id,
    type: "Radio",
    value,
    partIds: ["p1"],
    slots: {},
    status,
    evidence: [{ type: "photo", ref: "a.jpg" }],
    confidence: 0.9,
  });
  const items: Record<string, FilledItem> = {
    a: mkItem("a", "filled", "Pantile"),
    b: mkItem("b", "filled", "Yes"),
    c: mkItem("c", "conflict", "Pantile"),
  };
  const downgraded = applyVerifyChecks(items, [
    { item: "a", verdict: "not_supported", reason: "Photo is too dark." },
    { item: "b", verdict: "cannot_tell", reason: "Board is cropped." },
    { item: "c", verdict: "cannot_tell", reason: "Two photos disagree." },
  ]);
  assert.equal(downgraded, 2);
  assert.equal(items.a.status, "needs human");
  assert.match(items.a.reason ?? "", /Photo is too dark/);
  assert.equal(items.b.status, "needs human");
  assert.equal(items.c.status, "conflict");
});

test("gravel and membrane flat roofs map to Other without conflicting with matching transcript phrasing", () => {
  const { mapping } = loadConfig();
  const list = one([radio("t", "Tile type", ["Beaver tail", "Flat tile", "Frankfurt", "Pantile", "Other"])]);
  const { items } = reconcile(visit(list, [
    photoFact("roof_covering", "gravel", 0.95),
    saidFact("roof_covering", "flat gravel roof", 0.9),
  ]), mapping);
  assert.equal(items.t.status, "filled");
  assert.equal(items.t.value, "Other");
});

test("general term contained in specific observation agrees rather than raising false conflict", () => {
  const { mapping } = loadConfig();
  const list = one([radio("t", "Tile type", ["Beaver tail", "Flat tile", "Pantile", "Frankfurt pan", "Other"])]);
  assert.equal(isGeneralContainedInSpecific("concrete tiles", "Frankfurt pan concrete tiles", "Frankfurt pan"), true);
  assert.equal(isGeneralContainedInSpecific("clay tiles", "corrugated fibre cement sheets", "Other"), false);
  assert.equal(isGeneralContainedInSpecific("28 degrees", "45 degrees"), false);

  const agreed = reconcile(visit(list, [
    photoFact("roof_covering", "Frankfurt pan concrete tiles", 0.9),
    saidFact("roof_covering", "concrete tiles", 0.9),
  ]), mapping);
  assert.equal(agreed.items.t.status, "filled");
  assert.equal(agreed.items.t.value, "Frankfurt pan");
  assert.equal(agreed.items.t.evidence.length, 2);

  const realConflict = reconcile(visit(list, [
    photoFact("roof_covering", "Frankfurt pan concrete tiles", 0.9),
    saidFact("roof_covering", "beaver tail clay tiles", 0.9),
  ]), mapping);
  assert.equal(realConflict.items.t.status, "conflict");
});
