/**
 * The model stages: Map (template to facts), Perceive (photo to observations), Listen
 * (transcript to facts) and Verify (answer against evidence). Each makes its call through
 * packages/providers, validates what comes back, and writes its output into the visit
 * folder, where it doubles as the cache.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, askTools, config, endpointFor, type Part as MsgPart } from "../../providers/src/index.ts";
import { FILLABLE, partLabel } from "./checklist.ts";
import type { Checklist, Evidence, FilledItem, Observations, Transcript, TranscriptFacts } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CATEGORIES = ["roof", "roof_tile", "meter_cabinet", "house_connection", "heating_system", "heat_pump_location", "heat_pump_indoor", "solar_thermal", "existing_systems", "scaffolding", "access", "other"];
const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };

/** Reads the instruction and the response schema out of a file in prompts/. */
export function loadPrompt(name: string): { instruction: string; schema: object } {
  const text = readFileSync(join(ROOT, "prompts", `${name}.md`), "utf8");
  const instruction = text.split("## Instruction")[1]?.split("\n## ")[0]?.trim() ?? "";
  const block = text.match(/```json\n([\s\S]*?)```/);
  return { instruction, schema: block ? JSON.parse(block[1]) : { type: "object" } };
}

function dataUri(file: string): string {
  const ext = file.split(".").pop()!.toLowerCase();
  return `data:${MIME[ext] ?? "image/jpeg"};base64,${readFileSync(file).toString("base64")}`;
}

const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

/** Stage 1. Reads one photo and writes `<name>.observations.json` beside it. */
export async function perceive(visitDir: string, file: string): Promise<Observations> {
  const path = join(visitDir, "photos", file);
  const { instruction, schema } = loadPrompt("perceive");
  const raw = (await ask("perceive", sha(readFileSync(path)), join(visitDir, ".cache"), instruction, [{ type: "text", text: `Photo file: ${file}` }, { type: "image_url", image_url: { url: dataUri(path) } }], schema)) as Partial<Observations>;
  const clean: Observations = {
    category: CATEGORIES.includes(String(raw.category)) ? String(raw.category) : "other",
    observations: (Array.isArray(raw.observations) ? raw.observations : [])
      .filter((o) => o && typeof o.fact === "string" && o.value !== undefined)
      .map((o) => ({ fact: o.fact, value: o.value, confidence: typeof o.confidence === "number" ? Math.max(0, Math.min(1, o.confidence)) : 0.5 })),
    quality: { blur: Boolean(raw.quality?.blur), usable: raw.quality?.usable !== false },
  };
  writeFileSync(path.replace(/\.[^.]+$/, ".observations.json"), JSON.stringify(clean, null, 2));
  return clean;
}

/** Words that mark a segment as possibly about the home or the project. Small talk has none. */
const DOMAIN = /roof|tile|slate|asbestos|cabinet|meter|fuse|panel|solar|pv|battery|storage|heat ?pump|boiler|heating|gas|oil|hot water|tank|shower|wallbox|charger|car|own|rent|tenant|landlord|listed|heritage|monument|scaffold|neighbo|fence|garden|basement|cellar|attic|garage|month|year|soon|asap|spring|summer|autumn|winter|budget|offer|quote|kwh|kw|insulat|window|radiator|underfloor|dach|zähler|wärmepumpe|speicher/i;

/** Keeps segments with a domain term, plus the line before each one so answers keep their question. */
export function relevantSegments(transcript: Transcript): number[] {
  const keep = new Set<number>();
  transcript.segments.forEach((s, i) => {
    if (!DOMAIN.test(s.text)) return;
    keep.add(i);
    if (i > 0) keep.add(i - 1);
    if (i + 1 < transcript.segments.length && s.text.trim().endsWith("?")) keep.add(i + 1);
  });
  return [...keep].sort((a, b) => a - b);
}

type RawFact = TranscriptFacts["facts"][number];

/** One large call over the relevant lines. The style for a capable cloud model. */
async function listenWhole(visitDir: string, transcript: Transcript, idx: number[]): Promise<RawFact[]> {
  const { instruction, schema } = loadPrompt("listen");
  const lines = idx.map((i) => `${i} | ${transcript.segments[i].speaker} | ${transcript.segments[i].text}`).join("\n");
  const raw = (await ask("listen", sha(lines), join(visitDir, ".cache"), instruction, [{ type: "text", text: lines }], schema)) as Partial<TranscriptFacts>;
  return Array.isArray(raw.facts) ? raw.facts : [];
}

const YES_NO = new Set(["listed_building", "scaffolding_possible"]);
const LISTS: Record<string, string> = { interest: "interests", hot_water: "hot_water" };

/**
 * One small tool call per question and answer pair. The style for the small local model
 * trained from distil/listen/, whose task text and tools are read from the same files.
 */
async function listenPairs(visitDir: string, transcript: Transcript, idx: number[]): Promise<RawFact[]> {
  const job = JSON.parse(readFileSync(join(ROOT, "distil", "listen", "job_description.json"), "utf8")) as { task_description: string; tools: object[] };
  const facts: RawFact[] = [];
  const lists = new Map<string, RawFact>();
  for (const i of idx) {
    const user = `question: ${i > 0 ? transcript.segments[i - 1].text : ""}\nanswer: ${transcript.segments[i].text}`;
    for (const call of await askTools("listen", sha(user), join(visitDir, ".cache"), job.task_description, user, job.tools)) {
      if (call.name !== "report_fact") continue;
      const { key, value, quote, hedged } = call.arguments as { key?: string; value?: string; quote?: string; hedged?: boolean };
      if (typeof key !== "string" || typeof quote !== "string" || value === undefined) continue;
      const text = String(value).trim();
      if (LISTS[key]) {
        // Several calls for one list key in one line become one fact, quoted once.
        const id = `${LISTS[key]}:${i}`;
        const prior = lists.get(id);
        if (prior) { (prior.value as string[]).push(text.toLowerCase()); continue; }
        const fact: RawFact = { key: LISTS[key], value: [text.toLowerCase()], segment: i, quote, confidence: hedged ? 0.6 : 0.85, hedged: Boolean(hedged) };
        lists.set(id, fact);
        facts.push(fact);
        continue;
      }
      const typed: unknown = YES_NO.has(key) ? /^(yes|true)$/i.test(text) : key === "distance_to_neighbour_m" ? Number(text) : text;
      facts.push({ key, value: typed, segment: i, quote, confidence: hedged ? 0.6 : 0.85, hedged: Boolean(hedged) });
    }
  }
  return facts;
}

/** Stage 2. Extracts facts with quotes and writes `facts.json`. Facts whose quote is not in their segment are dropped. */
export async function listen(visitDir: string, transcript: Transcript): Promise<TranscriptFacts & { dropped: number; sent: number }> {
  const idx = relevantSegments(transcript);
  const ep = endpointFor("listen");
  const all = ep.ok && ep.listenStyle === "pairs" ? await listenPairs(visitDir, transcript, idx) : await listenWhole(visitDir, transcript, idx);
  const facts = all.filter((f) => {
    const seg = transcript.segments[f?.segment as number];
    return f && typeof f.key === "string" && typeof f.quote === "string" && f.quote.trim() && seg && seg.text.toLowerCase().includes(f.quote.toLowerCase());
  }).map((f) => ({ ...f, confidence: typeof f.confidence === "number" ? f.confidence : 0.5, hedged: Boolean(f.hedged) }));
  const out = { facts, dropped: all.length - facts.length, sent: idx.length };
  writeFileSync(join(visitDir, "facts.json"), JSON.stringify(out, null, 2));
  return out;
}

export type TemplateMapping = {
  choices: { item: string; fact: string | null; parts: { part: string; when: string[] }[] }[];
  slots: { item: string; part: string; category: string | null }[];
};

/** Stage 0. Maps a template's items to the fact vocabulary, once, and writes `checklist.mapping.json`. */
export async function mapTemplate(visitDir: string, checklist: Checklist): Promise<TemplateMapping> {
  const { instruction } = loadPrompt("map_template");
  const vocab = `${loadPrompt("perceive").instruction}\n\n${loadPrompt("listen").instruction}`;
  const items = checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).filter((i) => FILLABLE.has(i.type) && i.parts?.length)
    .map((i) => ({ id: i.id, type: i.type, title: i.title, parts: i.parts!.map((p) => ({ id: p.id, label: partLabel(p) })) }));
  const schema = { type: "object", required: ["choices", "slots"], properties: { choices: { type: "array" }, slots: { type: "array" } } };
  const raw = (await ask("map", sha(JSON.stringify(items)), join(visitDir, ".cache"), instruction, [{ type: "text", text: `Fact vocabulary:\n${vocab}\n\nChecklist items:\n${JSON.stringify(items)}` }], schema)) as Partial<TemplateMapping>;
  const ids = new Map(items.map((i) => [i.id, new Set(i.parts.map((p) => p.id))]));
  const clean: TemplateMapping = {
    choices: (raw.choices ?? []).filter((c) => c && ids.has(c.item)).map((c) => ({ item: c.item, fact: c.fact || null, parts: (c.parts ?? []).filter((p) => ids.get(c.item)!.has(p.part) && Array.isArray(p.when)) })),
    slots: (raw.slots ?? []).filter((s) => s && ids.get(s.item)?.has(s.part)).map((s) => ({ item: s.item, part: s.part, category: CATEGORIES.includes(String(s.category)) ? s.category : null })),
  };
  writeFileSync(join(visitDir, "checklist.mapping.json"), JSON.stringify(clean, null, 2));
  return clean;
}

export function readTemplateMapping(visitDir: string): TemplateMapping | null {
  const file = join(visitDir, "checklist.mapping.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as TemplateMapping) : null;
}

/**
 * Stage 4. Asks, for every filled or conflict item, whether its evidence supports its
 * value. It only ever downgrades: an unsupported answer becomes "needs human" with the reason.
 */
export async function verify(visitDir: string, items: Record<string, FilledItem>): Promise<number> {
  const { instruction, schema } = loadPrompt("verify");
  const check = Object.entries(items).filter(([, i]) => (i.status === "filled" || i.status === "conflict") && i.type !== "Image" && !i.evidence.some((e) => e.type === "human"));
  if (check.length === 0) return 0;
  const photos = [...new Set(check.flatMap(([, i]) => i.evidence.filter((e): e is Extract<Evidence, { type: "photo" }> => e.type === "photo").map((e) => e.ref)))]
    .filter((f) => existsSync(join(visitDir, "photos", f))).slice(0, config().verify_max_photos);
  const text = check.map(([id, i]) => {
    const ev = i.evidence.map((e) => (e.type === "photo" ? `photo ${e.ref}` : e.type === "transcript" ? `said: "${e.quote}"` : "")).filter(Boolean).join("; ");
    return `item ${id} | ${i.title} | proposed: ${JSON.stringify(i.value)} | evidence: ${ev}`;
  }).join("\n");
  const parts: MsgPart[] = [{ type: "text", text: `Photos attached in this order: ${photos.join(", ") || "none"}\n\n${text}` }, ...photos.map((f) => ({ type: "image_url", image_url: { url: dataUri(join(visitDir, "photos", f)) } }) as MsgPart)];
  const raw = (await ask("verify", sha(text + photos.join()), join(visitDir, ".cache"), instruction, parts, schema)) as { checks?: { item: string; verdict: string; reason: string }[] };
  let downgraded = 0;
  for (const c of raw.checks ?? []) {
    const item = items[c.item];
    if (!item || c.verdict === "supported" || !["not_supported", "cannot_tell"].includes(c.verdict)) continue;
    if (item.status !== "filled" && item.status !== "conflict") continue;
    item.status = "needs human";
    item.reason = `The check of this answer against its evidence said: ${String(c.reason).slice(0, 200)}`;
    downgraded += 1;
  }
  return downgraded;
}
