/**
 * The model stages: Map (template to facts), Perceive (photo to observations), Listen
 * (transcript to facts) and Verify (answer against evidence). Each makes its call through
 * packages/providers, validates what comes back, and writes its output into the visit
 * folder, where it doubles as the cache.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ask, askTools, config, endpointFor, type Part as MsgPart } from "../../providers/src/index.ts";
import { FILLABLE, partLabel } from "./checklist.ts";
import type { Checklist, Evidence, FilledItem, Observations, Transcript, TranscriptFacts } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CATEGORIES = ["roof", "roof_tile", "meter_cabinet", "house_connection", "heating_system", "heat_pump_location", "heat_pump_indoor", "solar_thermal", "existing_systems", "scaffolding", "access", "other"];
const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const PHOTO_NUM_KEYS = new Set(["main_fuse_rating_a", "distance_to_neighbour_m", "meter_count"]);

/** Reads the instruction and the response schema out of a file in prompts/. */
export function loadPrompt(name: string): { instruction: string; schema: object } {
  const text = readFileSync(join(ROOT, "prompts", `${name}.md`), "utf8");
  const instruction = text.split("## Instruction")[1]?.split("\n## ")[0]?.trim() ?? "";
  const block = text.match(/```json\n([\s\S]*?)```/);
  return { instruction, schema: block ? JSON.parse(block[1]) : { type: "object" } };
}

/** Encodes a photo as a data URI, downscaling huge photos or HEIC files with sips when available. */
function dataUri(file: string): string {
  const ext = file.split(".").pop()!.toLowerCase();
  const size = statSync(file).size;
  if ((ext === "heic" || size > MAX_IMAGE_BYTES) && existsSync("/usr/bin/sips")) {
    const tmpDir = join(tmpdir(), "jagro-img");
    mkdirSync(tmpDir, { recursive: true });
    const out = join(tmpDir, `${createHash("sha256").update(file).digest("hex").slice(0, 16)}.jpg`);
    try {
      execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", "1600", file, "--out", out], { stdio: "ignore" });
      const buf = readFileSync(out);
      rmSync(out, { force: true });
      return `data:image/jpeg;base64,${buf.toString("base64")}`;
    } catch {
      rmSync(out, { force: true });
    }
  }
  return `data:${MIME[ext] ?? "image/jpeg"};base64,${readFileSync(file).toString("base64")}`;
}

const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

function normalizeObservationValue(fact: string, value: unknown): unknown {
  if (typeof value === "string" && PHOTO_NUM_KEYS.has(fact)) {
    const n = Number(value.replace(/[^\d.-]/g, ""));
    if (value.trim() && Number.isFinite(n)) return n;
  }
  return value;
}

/** Stage 1. Reads one photo and writes `<name>.observations.json` beside it. */
export async function perceive(visitDir: string, file: string): Promise<Observations> {
  const path = join(visitDir, "photos", file);
  const { instruction, schema } = loadPrompt("perceive");
  const raw = (await ask("perceive", sha(readFileSync(path)), join(visitDir, ".cache"), instruction, [{ type: "text", text: `Photo file: ${file}` }, { type: "image_url", image_url: { url: dataUri(path) } }], schema)) as Partial<Observations>;
  const clean: Observations = {
    category: CATEGORIES.includes(String(raw.category)) ? String(raw.category) : "other",
    observations: (Array.isArray(raw.observations) ? raw.observations : [])
      .filter((o) => o && typeof o.fact === "string" && o.value !== undefined && String(o.value).trim() !== "")
      .map((o) => ({ fact: o.fact, value: normalizeObservationValue(o.fact, o.value), confidence: typeof o.confidence === "number" ? Math.max(0, Math.min(1, o.confidence)) : 0.5 })),
    quality: { blur: Boolean(raw.quality?.blur), usable: raw.quality?.usable !== false },
  };
  writeFileSync(path.replace(/\.[^.]+$/, ".observations.json"), JSON.stringify(clean, null, 2));
  return clean;
}

/** Concrete site, equipment and checklist terms. Everyday words (year, month, car, own, soon) are left out so small talk is dropped. */
const DOMAIN_TERM = /\b(roof(?:s|top|ing|er)?|tile(?:s|d)?|pantile\w*|beaver[- ]tail\w*|frankfurt|slate\w*|asbestos|eternit|corrugat\w*|fibre[- ]cement|fiber[- ]cement|pitch|degrees|rafter\w*|dormer\w*|meter\s*(?:cabinet\w*|box\w*|number\w*|slot\w*|location\w*|merge\w*|change\w*|reading\w*)|(?:active|second|only|separate|main)\s+meter\w*|spinning\s+disc|cabinet\w*|fuse(?:\s*box|\w*)|breaker\w*|mcb|rcd|(?:main|house|service)\s+connection|1\.8\.0|2\.8\.0|(?:1|one)\s+[A-Z]\s+[A-Z]\s+[A-Z]|photovolta\w*|pv|solar(?:\s+thermal|\s+panel\w*|\s+module\w*|\s+collector\w*|\s+tank\w*|\s+on)?|balcony\s+(?:module\w*|solar|power)|batter(?:y|ies)|wallbox\w*|ev\s+charger\w*|(?:want|after|like|only|just|interested\s+in|looking\s+at|thinking\s+about)\b[^.?!]{0,35}\bheat\s*pump\w*|boiler\w*|(?:gas|oil|pellet|wood|underfloor)\s+heating|instant(?:aneous)?\s+(?:water\s+)?heater\w*|hot\s+water|(?:water|buffer|storage|hybrid|oil)\s+tank\w*|cylinder\w*|radiator\w*|underfloor|listed(?:\s+building)?|heritage|monument|conservation\s+area|denkmal\w*|owner(?:-occupier|ship)?|landlord\w*|tenant\w*|primary\s+residence|we\s+rent|rented|scaffold(?:ing|s|er\w*)?|neighbou?r(?:'s|s'|ing|s)?|narrow\w*|tight\s+spot|passage\w*|doorway\w*|(?:stair\w*|door|ceiling|beam)\b[^.?!]{0,40}\b(?:wide|width|high|height|lowest|centimet\w*|cm)|kwp|kilowatt[- ]peak|14\s*a|paragraph\s+fourteen|enwg|module\s+(?:[12]|one|two)|eebus|relay|energy\s+manag\w*|date\s+of\s+birth|single[- ]family|multi[- ]family|semi[- ]detached|mid[- ]terrace\w*|terraced\s+house|detached\s+house|as\s+soon\s+as\s+possible|asap|(?:(?:two|three|four|five|six|twelve|\d+)(?:\s*(?:to|-|or|,)\s*|\s+)){1,3}(?:three|four|five|six|twelve|\d+)\s*months|dach\w*|zähler\w*|wärmepumpe\w*|speicher\w*)\b/i;

/** Questions whose direct answer on the next line may carry a fact without repeating a domain noun. */
const DOMAIN_QUESTION = /\b(own\s+the\s+(?:house|building|place|property)|are\s+you\s+the\s+owner|do\s+you\s+own|when\s+(?:would\s+you\s+like|should\s+(?:we|this|the\s+project)|do\s+we\s+install|you'd\s+be\s+ready)|ready\s+to\s+install|carried\s+out|timeframe|timeline|what\s+are\s+you\s+after|what\s+would\s+you\s+like|thinking\s+about\s+pv|heat\s+water|get\s+hot\s+water|hot\s+water\s+(?:made|supplied|done)|competing\s+offer|another\s+offer|other\s+offer|anything\s+else\s+i\s+should\s+know|date\s+of\s+birth|how\s+far\s+is\s+(?:it\s+to\s+)?the\s+neighbou?r)/i;

/** Keeps segments with a domain term, plus direct question-and-answer pairs on domain topics. */
export function relevantSegments(transcript: Transcript): number[] {
  const keep = new Set<number>();
  const segs = transcript.segments;
  segs.forEach((s, i) => {
    const text = s.text.trim();
    const hasTerm = DOMAIN_TERM.test(text);
    const hasQuestion = DOMAIN_QUESTION.test(text);
    if (!hasTerm && !hasQuestion) return;
    keep.add(i);
    if ((text.endsWith("?") || hasQuestion) && i + 1 < segs.length) keep.add(i + 1);
    if (i > 0 && segs[i - 1].text.trim().endsWith("?")) keep.add(i - 1);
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

const YES_NO = new Set(["listed_building", "scaffolding_possible", "smart_energy_management", "competing_offer", "meters_merge", "meter_change", "existing_pv"]);
const LISTS: Record<string, string> = { interest: "interests", hot_water: "hot_water" };
const LIST_KEYS = new Set(["interests", "hot_water"]);
const KNOWN_FACTS = new Set([
  "roof_covering", "roof_obstacle", "roof_pitch", "cabinet_backing", "fuse_type", "free_space",
  "main_fuse_rating_a", "meter_number", "meter_reading_kwh", "meter_count", "distance_to_neighbour_m",
  "existing_system", "heating_type", "hot_water", "property_type", "nameplate_text",
  "interests", "ownership", "listed_building", "timing", "meter_cabinet_state", "meter_location",
  "meters_merge", "meter_change", "existing_pv", "scaffolding_possible", "desired_kwp",
  "smart_energy_management", "competing_offer", "enwg_14a_option", "control_box_connection",
  "passage_dimensions", "customer_dob", "note",
  "meter_cabinet_outdated", "has_solar_thermal",
]);

function normalizeFactValue(key: string, value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (YES_NO.has(key)) {
      if (/^(yes|true)$/i.test(trimmed)) return true;
      if (/^(no|false)$/i.test(trimmed)) return false;
    }
    if (key === "distance_to_neighbour_m") {
      const n = Number(trimmed.replace(/[^\d.-]/g, ""));
      if (trimmed && Number.isFinite(n)) return n;
    }
    if (key === "desired_kwp") {
      if (/whole\s+roof|full\s+roof|as\s+much\s+as\s+possible/i.test(trimmed)) return "as much as possible";
      if (!/^(<\s*5|5-7|7-10|10-15)\b/i.test(trimmed)) {
        const nums = [...trimmed.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter(Number.isFinite);
        if (nums.length > 0) {
          const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
          if (avg < 5) return "< 5 kWp";
          if (avg <= 7) return "5-7 kWp";
          if (avg < 10) return "7-10 kWp";
          if (avg <= 15) return "10-15 kWp";
        }
      }
    }
    if (LIST_KEYS.has(key)) return trimmed.split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
  }
  return value;
}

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
  }).map((f) => ({
    ...f,
    value: normalizeFactValue(f.key, f.value),
    confidence: typeof f.confidence === "number" ? Math.max(0, Math.min(1, f.confidence)) : 0.5,
    hedged: Boolean(f.hedged),
  }));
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
  const derivedVocab = "Derived facts (derived from observations and transcript):\n- `meter_cabinet_outdated` (\"true\" or \"false\")\n- `has_solar_thermal` (\"true\" or \"false\")";
  const vocab = `${loadPrompt("perceive").instruction}\n\n${loadPrompt("listen").instruction}\n\n${derivedVocab}`;
  const items = checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).filter((i) => FILLABLE.has(i.type) && i.parts?.length)
    .map((i) => ({ id: i.id, type: i.type, title: i.title, parts: i.parts!.map((p) => ({ id: p.id, label: partLabel(p) })) }));
  const schema = {
    type: "object",
    required: ["choices", "slots"],
    properties: {
      choices: {
        type: "array",
        items: {
          type: "object",
          required: ["item", "fact", "parts"],
          properties: {
            item: { type: "string" },
            fact: { type: "string" },
            parts: {
              type: "array",
              items: {
                type: "object",
                required: ["part", "when"],
                properties: { part: { type: "string" }, when: { type: "array", items: { type: "string" } } },
              },
            },
          },
        },
      },
      slots: {
        type: "array",
        items: {
          type: "object",
          required: ["item", "part", "category"],
          properties: { item: { type: "string" }, part: { type: "string" }, category: { type: "string" } },
        },
      },
    },
  };
  const raw = (await ask("map", sha(JSON.stringify({ items, vocab })), join(visitDir, ".cache"), instruction, [{ type: "text", text: `Fact vocabulary:\n${vocab}\n\nChecklist items:\n${JSON.stringify(items)}` }], schema)) as Partial<TemplateMapping>;
  const ids = new Map(items.map((i) => [i.id, new Set(i.parts.map((p) => p.id))]));
  const clean: TemplateMapping = {
    choices: (raw.choices ?? []).filter((c) => c && ids.has(c.item)).map((c) => {
      const factKey = typeof c.fact === "string" ? c.fact.trim() : "";
      return { item: c.item, fact: KNOWN_FACTS.has(factKey) ? factKey : null, parts: (c.parts ?? []).filter((p) => ids.get(c.item)!.has(p.part) && Array.isArray(p.when)) };
    }),
    slots: (raw.slots ?? []).filter((s) => s && ids.get(s.item)?.has(s.part)).map((s) => ({ item: s.item, part: s.part, category: CATEGORIES.includes(String(s.category)) ? s.category : null })),
  };
  writeFileSync(join(visitDir, "checklist.mapping.json"), JSON.stringify(clean, null, 2));
  return clean;
}

export function readTemplateMapping(visitDir: string): TemplateMapping | null {
  const file = join(visitDir, "checklist.mapping.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as TemplateMapping) : null;
}

export function applyVerifyChecks(items: Record<string, FilledItem>, checks: { item: string; verdict: string; reason: string }[]): number {
  let downgraded = 0;
  for (const c of checks) {
    const item = items[c.item];
    if (!item || c.verdict === "supported" || !["not_supported", "cannot_tell"].includes(c.verdict)) continue;
    if (item.status !== "filled") continue;
    item.status = "needs human";
    item.reason = `The check of this answer against its evidence said: ${String(c.reason).slice(0, 200)}`;
    downgraded += 1;
  }
  return downgraded;
}

/**
 * Stage 4. Asks, for every filled or conflict item, whether its evidence supports its
 * value. It only ever downgrades: an unsupported answer becomes "needs human" with the reason.
 */
export async function verify(visitDir: string, items: Record<string, FilledItem>, opts: { saveVerified?: boolean } = {}): Promise<number> {
  const { instruction, schema } = loadPrompt("verify");
  const check = Object.entries(items).filter(([, i]) =>
    (i.status === "filled" || i.status === "conflict") &&
    i.type !== "Image" &&
    !i.evidence.some((e) => e.type === "human") &&
    i.evidence.every((e) => e.type !== "photo" || existsSync(join(visitDir, "photos", e.ref)))
  );
  if (check.length === 0) return 0;
  const transcriptPath = join(visitDir, "transcript.json");
  const transcript = existsSync(transcriptPath) ? (JSON.parse(readFileSync(transcriptPath, "utf8")) as Transcript) : null;
  const photos = [...new Set(check.flatMap(([, i]) => i.evidence.filter((e): e is Extract<Evidence, { type: "photo" }> => e.type === "photo").map((e) => e.ref)))]
    .filter((f) => existsSync(join(visitDir, "photos", f))).slice(0, config().verify_max_photos);
  const text = check.map(([id, i]) => {
    const ev = i.evidence.map((e) => {
      if (e.type === "photo") return `photo ${e.ref}`;
      if (e.type === "transcript") {
        const prev = e.segment > 0 ? transcript?.segments[e.segment - 1]?.text : undefined;
        return `said: "${e.quote}"${prev ? ` (in reply to "${prev}")` : ""}`;
      }
      return "";
    }).filter(Boolean).join("; ");
    return `item ${id} | ${i.title} | proposed: ${JSON.stringify(i.value)} | evidence: ${ev}`;
  }).join("\n");
  const parts: MsgPart[] = [{ type: "text", text: `Photos attached in this order: ${photos.join(", ") || "none"}\n\n${text}` }, ...photos.map((f) => ({ type: "image_url", image_url: { url: dataUri(join(visitDir, "photos", f)) } }) as MsgPart)];
  const raw = (await ask("verify", sha(text + photos.join()), join(visitDir, ".cache"), instruction, parts, schema)) as { checks?: { item: string; verdict: string; reason: string }[] };
  const checks = raw.checks ?? [];
  if (opts.saveVerified) writeFileSync(join(visitDir, "verified.json"), JSON.stringify({ checks }, null, 2));
  return applyVerifyChecks(items, checks);
}
