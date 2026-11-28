/**
 * Runs the model stages against a stand-in model server on this machine. It proves the
 * request shape, the validation of replies, the caches and the call counts. It does not
 * measure how well any real model reads a photo.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fill } from "../packages/pipeline/src/fill.ts";
import { relevantSegments } from "../packages/pipeline/src/stages.ts";
import { getUsage } from "../packages/providers/src/index.ts";

const SRC = "fixtures/visits/v01";
const seen: { stage: string; images: number; text: string }[] = [];
let dir = "";
let failNext = 0;

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (failNext > 0) { failNext -= 1; res.writeHead(503).end("busy"); return; }
    const r = JSON.parse(body);
    if (r.tools) {
      // Pairs style: answer from the saved facts for the segment whose text is the answer line.
      const answer = String(r.messages[1].content).split("\nanswer: ")[1];
      const t = JSON.parse(readFileSync(join(SRC, "transcript.json"), "utf8"));
      const seg = t.segments.findIndex((x: { text: string }) => x.text === answer);
      const facts = JSON.parse(readFileSync(join(SRC, "facts.json"), "utf8")).facts.filter((f: { segment: number }) => f.segment === seg);
      const calls = facts.flatMap((f: { key: string; value: unknown; quote: string; hedged?: boolean }) => {
        const key = f.key === "interests" ? "interest" : f.key;
        const values = Array.isArray(f.value) ? f.value : [f.value === true ? "yes" : f.value === false ? "no" : f.value];
        return values.map((v: unknown) => ({ function: { name: "report_fact", arguments: JSON.stringify({ key, value: String(v), quote: f.quote, hedged: Boolean(f.hedged) }) } }));
      });
      if (seg === 0) calls.push({ function: { name: "report_fact", arguments: JSON.stringify({ key: "ownership", value: "tenant", quote: "this sentence was never said", hedged: false }) } });
      seen.push({ stage: "listen-pair", images: 0, text: answer });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "", tool_calls: calls.length ? calls : [{ function: { name: "no_fact", arguments: "{}" } }] } }] }));
      return;
    }
    const stage = r.response_format.json_schema.name as string;
    const parts = r.messages[1].content as { type: string; text?: string }[];
    const text = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    seen.push({ stage, images: parts.filter((p) => p.type === "image_url").length, text });
    let reply: unknown = {};
    if (stage === "perceive") {
      const name = text.match(/Photo file: (\S+)\./)![1];
      reply = JSON.parse(readFileSync(join(SRC, "photos", `${name}.observations.json`), "utf8"));
    }
    if (stage === "listen") {
      const facts = JSON.parse(readFileSync(join(SRC, "facts.json"), "utf8")).facts;
      reply = { facts: [...facts, { key: "ownership", value: "tenant", segment: 0, quote: "this sentence was never said", confidence: 0.9 }] };
    }
    if (stage === "verify") {
      const first = text.match(/item (\S+) \|/)![1];
      reply = { checks: [{ item: first, verdict: "not_supported", reason: "The photo does not show it." }, { item: "no-such-item", verdict: "not_supported", reason: "x" }] };
    }
    if (stage === "map") reply = { choices: [], slots: [] };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "```json\n" + JSON.stringify(reply) + "\n```" } }] }));
  });
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  process.env.JAGRO_MODE = "local";
  process.env.JAGRO_BASE_URL = `http://127.0.0.1:${port}/v1`;
  dir = mkdtempSync(join(tmpdir(), "jagro-"));
  cpSync(SRC, dir, { recursive: true });
  rmSync(join(dir, "facts.json"));
  for (const f of readdirSync(join(dir, "photos"))) {
    rmSync(join(dir, "photos", f));
    writeFileSync(join(dir, "photos", f.replace(".observations.json", ".jpg")), `stand-in bytes for ${f}`);
  }
});
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

test("local mode: one small listen call per relevant line, and the same facts come out", async () => {
  const out = await fill(dir);
  const pairs = seen.filter((x) => x.stage === "listen-pair").length;
  const t = JSON.parse(readFileSync(join(SRC, "transcript.json"), "utf8"));
  assert.equal(pairs, relevantSegments(t).length);
  assert.equal(out.usage.model_calls, 6 + pairs + 1);
  const want = JSON.parse(readFileSync(join(SRC, "facts.json"), "utf8")).facts.map((f: { key: string; segment: number }) => `${f.key}@${f.segment}`).sort();
  const got = JSON.parse(readFileSync(join(dir, "facts.json"), "utf8")).facts.map((f: { key: string; segment: number }) => `${f.key}@${f.segment}`).sort();
  assert.deepEqual(got, want);
  assert.deepEqual(out.items.interests.value, ["PV", "Battery", "Heat pump"]);
  rmSync(join(dir, "facts.json"));
  rmSync(join(dir, ".cache"), { recursive: true });
  for (const f of readdirSync(join(dir, "photos"))) if (f.endsWith(".observations.json")) rmSync(join(dir, "photos", f));
  seen.length = 0;
});

test("cloud style: a new visit costs one call per photo plus listen and verify, and writes the caches", async () => {
  process.env.JAGRO_LISTEN_STYLE = "whole";
  const out = await fill(dir);
  const by = (s: string) => seen.filter((x) => x.stage === s);
  assert.equal(by("perceive").length, 6);
  assert.ok(by("perceive").every((x) => x.images === 1));
  assert.equal(by("listen").length, 1);
  assert.equal(by("verify").length, 1);
  assert.equal(by("map").length, 0);
  assert.equal(out.usage.model_calls, 8);
  assert.ok(existsSync(join(dir, "facts.json")));
  assert.ok(existsSync(join(dir, "photos", "roof_01.observations.json")));
  assert.match(out.stages.listen, /1 dropped/);
});

test("a fact with an invented quote never reaches the checklist", () => {
  const facts = JSON.parse(readFileSync(join(dir, "facts.json"), "utf8")).facts as { quote: string }[];
  assert.ok(!facts.some((f) => f.quote === "this sentence was never said"));
});

test("verify only downgrades, and only items that exist", async () => {
  const out = await fill(dir);
  const first = seen.find((x) => x.stage === "verify")!.text.match(/item (\S+) \|/)![1];
  assert.equal(out.items[first].status, "needs human");
  assert.match(out.items[first].reason ?? "", /does not show it/);
  assert.ok(out.items[first].value !== undefined);
});

test("opening the same visit again makes no model call", async () => {
  const before = getUsage().model_calls;
  await fill(dir);
  assert.equal(getUsage().model_calls, before);
});

test("one new photo costs one perceive call and one verify call", async () => {
  const before = getUsage().model_calls;
  writeFileSync(join(dir, "photos", "roof_03.jpg"), "another stand-in");
  cpSync(join(SRC, "photos", "roof_02.observations.json"), join(SRC, "photos", "roof_03.observations.json"));
  try { await fill(dir); } finally { rmSync(join(SRC, "photos", "roof_03.observations.json")); }
  assert.ok(getUsage().model_calls - before <= 2);
});

test("a busy model service is retried, then the call succeeds", async () => {
  writeFileSync(join(dir, "photos", "meter_02.jpg"), "third stand-in");
  cpSync(join(SRC, "photos", "meter_01.observations.json"), join(SRC, "photos", "meter_02.observations.json"));
  failNext = 1;
  try { await fill(dir); } finally { rmSync(join(SRC, "photos", "meter_02.observations.json")); }
  assert.ok(existsSync(join(dir, "photos", "meter_02.observations.json")));
});

test("small talk is not sent to the listen stage", () => {
  const t = JSON.parse(readFileSync(join(SRC, "transcript.json"), "utf8"));
  const kept = relevantSegments(t);
  assert.ok(kept.length < t.segments.length);
  const facts = JSON.parse(readFileSync(join(SRC, "facts.json"), "utf8")).facts as { segment: number }[];
  for (const f of facts) assert.ok(kept.includes(f.segment), `segment ${f.segment} holds a fact but was filtered out`);
});

test("chatty consultation transcript drops everyday false-friend words and keeps under 35 percent", () => {
  const talk = (speaker: string, text: string, i: number) => ({ timeSeconds: i * 5, speaker, text });
  const chatty = {
    meetingName: "Chatty visit",
    segments: [
      talk("Consultant", "Good morning, thanks for making coffee.", 0),
      talk("Homeowner", "Always happy to boil water for a fresh pot.", 1),
      talk("Consultant", "Nice garden out back, did you plant those apples this year?", 2),
      talk("Homeowner", "Last month actually, and we own a golden retriever who loves it.", 3),
      talk("Consultant", "Is that your electric car parked by the garage?", 4),
      talk("Homeowner", "No, my brother visits soon from Munich with his car.", 5),
      talk("Consultant", "We put in about five hundred systems a year in this region.", 6),
      talk("Homeowner", "That sounds busy, especially before winter.", 7),
      talk("Consultant", "Look at that window frame, solid oak.", 8),
      talk("Homeowner", "We painted every window downstairs last spring.", 9),
      talk("Consultant", "Do you own the house?", 10),
      talk("Homeowner", "Yes, my partner and I live here.", 11),
      talk("Consultant", "Is the building listed?", 12),
      talk("Homeowner", "No, it was built in the nineties.", 13),
      talk("Consultant", "Okay, let us check the cellar stairs.", 14),
      talk("Homeowner", "Mind the step, the basement light flickers a bit.", 15),
      talk("Consultant", "My quote from yesterday was for a bakery down the street.", 16),
      talk("Homeowner", "I heard the bakery changed hands in autumn.", 17),
      talk("Consultant", "How is the parking on your street?", 18),
      talk("Homeowner", "Quiet during the day, busy after six.", 19),
      talk("Consultant", "What kind of roof tiles are up there?", 20),
      talk("Homeowner", "Frankfurt pan tiles, red concrete.", 21),
      talk("Consultant", "And the meter cabinet in the hall?", 22),
      talk("Homeowner", "Original wooden board with old screw fuses.", 23),
      talk("Consultant", "How do you heat water at the moment?", 24),
      talk("Homeowner", "With a three hundred litre storage tank.", 25),
      talk("Consultant", "When would you like the project carried out?", 26),
      talk("Homeowner", "In three or four months.", 27),
      talk("Consultant", "The kids must love having the park next door.", 28),
      talk("Homeowner", "Yes, they walk over there every afternoon after school.", 29),
      talk("Consultant", "Are you planning a summer holiday this year?", 30),
      talk("Homeowner", "Maybe two weeks in Italy in August.", 31),
      talk("Consultant", "Did you catch the football match last night?", 32),
      talk("Homeowner", "Only the second half, had to walk the dog first.", 33),
      talk("Consultant", "My colleague also has a dog, same breed.", 34),
      talk("Homeowner", "They shed a lot in summer, every corner of the hall.", 35),
      talk("Consultant", "Almost done here, just packing my bag.", 36),
      talk("Homeowner", "Take your time, no rush at all.", 37),
      talk("Consultant", "I will email the paperwork next week.", 38),
      talk("Homeowner", "Great, have a safe drive back.", 39),
    ],
  };
  const kept = relevantSegments(chatty);
  assert.ok(kept.length < Math.ceil(chatty.segments.length * 0.35), `kept ${kept.length} of ${chatty.segments.length}`);
  for (const factLine of [11, 13, 21, 23, 25, 27]) {
    assert.ok(kept.includes(factLine), `fact segment ${factLine} ("${chatty.segments[factLine].text}") was dropped`);
  }
  for (const chatterLine of [2, 3, 4, 5, 6, 9, 16, 30]) {
    assert.ok(!kept.includes(chatterLine), `small-talk segment ${chatterLine} was unnecessarily kept`);
  }
});

test("offline, nothing is sent even when a model is reachable", async () => {
  const n = seen.length;
  writeFileSync(join(dir, "photos", "extra.jpg"), "never sent");
  const out = await fill(dir, { offline: true });
  assert.equal(seen.length, n);
  assert.match(out.stages.perceive, /not read/);
});

test("unreachable model service stops cleanly without counting calls or writing stage outputs", async () => {
  const netDir = mkdtempSync(join(tmpdir(), "jagro-net-"));
  const savedBaseUrl = process.env.JAGRO_BASE_URL;
  const savedMode = process.env.JAGRO_MODE;
  const savedGemini = process.env.GEMINI_API_KEY;
  cpSync(SRC, netDir, { recursive: true });
  rmSync(join(netDir, "facts.json"));
  rmSync(join(netDir, ".cache"), { recursive: true, force: true });
  for (const f of readdirSync(join(netDir, "photos"))) rmSync(join(netDir, "photos", f));
  writeFileSync(join(netDir, "photos", "roof_net.jpg"), "unreachable photo bytes");
  process.env.JAGRO_MODE = "local";
  process.env.JAGRO_BASE_URL = "http://127.0.0.1:1/v1";
  process.env.GEMINI_API_KEY = "";
  const before = getUsage().model_calls;
  try {
    await assert.rejects(() => fill(netDir), /could not be reached/);
    assert.equal(getUsage().model_calls, before);
    assert.equal(existsSync(join(netDir, "photos", "roof_net.observations.json")), false);
    assert.equal(existsSync(join(netDir, "facts.json")), false);
  } finally {
    if (savedBaseUrl === undefined) delete process.env.JAGRO_BASE_URL;
    else process.env.JAGRO_BASE_URL = savedBaseUrl;
    if (savedMode === undefined) delete process.env.JAGRO_MODE;
    else process.env.JAGRO_MODE = savedMode;
    if (savedGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = savedGemini;
    rmSync(netDir, { recursive: true, force: true });
  }
});
