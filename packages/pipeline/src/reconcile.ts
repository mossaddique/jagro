/**
 * Stage 3, Reconcile. Plain code, no model call. For each visible checklist item it
 * gathers the facts that can answer it, decides a value and a status, and keeps every
 * source as evidence. It never fills an item without evidence and never writes a value
 * that is not one of the item's options.
 */
import { loadLearnedRules, type LearnedRule } from "./ledger.ts";
import { partLabel, walk } from "./checklist.ts";
import type { Evidence, Fact, FilledItem, Item, Part, Photo, Visit } from "./types.ts";

type MapEntry = { when: string[]; part: string[]; partId?: string };
type Range = { below?: number; part: string[] };
type Choice = { id: string; titles: string[]; types: string[]; fact: string; map?: MapEntry[]; fallbackMap?: MapEntry[]; ranges?: Range[] };
type Derived = { key: string; value: unknown; when_any: { fact: string; contains: string[] }[] };
type FreetextRule = { id: string; titles: string[]; fact: string; tolerance?: number; multiple?: boolean; topics?: string[] };
/** A template's own mapping, written once by the Map stage. It takes precedence over title keywords. */
export type TemplateMap = { choices: { item: string; fact: string | null; parts: { part: string; when: string[] }[] }[]; slots: { item: string; part: string; category: string | null }[] };

export type Mapping = {
  needs_human_below: number;
  derived: Derived[];
  choices: Choice[];
  freetext: FreetextRule[];
  slots: { category: string; titles: string[] }[];
};

const squash = (s: unknown) => String(s).toLowerCase().replace(/\s+/g, "");
const lower = (s: unknown) => String(s).toLowerCase();
const titleHas = (title: string | undefined, needles: string[]) => needles.some((n) => lower(title ?? "").includes(n));

const NEUTRAL_FILLERS = new Set(["the", "a", "an", "some", "normal", "standard", "regular", "ordinary"]);
const NEGATION_WORDS = new Set(["no", "not", "none", "without", "never"]);

function contentWords(raw: string): string[] {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
    .filter((w) => w && !NEUTRAL_FILLERS.has(w));
}

function numericTokens(raw: string): string[] {
  return raw.match(/\d+(?:\.\d+)?/g) ?? [];
}

/** True when a general answer (for example "concrete tiles") is wholly contained in a more specific one (for example "Frankfurt pan concrete tiles"). */
export function isGeneralContainedInSpecific(generalRaw: string, specificRaw: string, specificLabel = ""): boolean {
  const gWords = contentWords(generalRaw);
  const sWords = contentWords(`${specificRaw} ${specificLabel}`);
  if (gWords.length === 0 || sWords.length === 0) return false;
  const gNeg = gWords.filter((w) => NEGATION_WORDS.has(w));
  const sNeg = sWords.filter((w) => NEGATION_WORDS.has(w));
  if (gNeg.join(",") !== sNeg.join(",")) return false;
  const gNums = numericTokens(generalRaw);
  const sNums = numericTokens(`${specificRaw} ${specificLabel}`);
  if (gNums.length > 0 && sNums.length > 0 && gNums.join(",") !== sNums.join(",")) return false;
  const sSet = new Set(sWords);
  if (gWords.every((w) => sSet.has(w))) return true;
  const gCompact = squash(gWords.join(" "));
  const sCompact = squash(sWords.join(" "));
  return gCompact.length >= 3 && sCompact.includes(gCompact);
}

function sourceId(e: Evidence): string {
  if (e.type === "photo") return `photo:${e.ref}`;
  if (e.type === "transcript") return `transcript:${e.segment}`;
  return `${e.type}:${e.ref}`;
}

/** Adds facts that follow from others, such as "outdated" from "wooden board". Each source fires at most one rule per derived key. */
export function withDerived(facts: Fact[], mapping: Mapping): Fact[] {
  const out = [...facts];
  const seen = new Set<string>();
  for (const rule of mapping.derived) {
    for (const cond of rule.when_any) {
      for (const f of facts) {
        if (f.key !== cond.fact) continue;
        const id = `${rule.key}::${sourceId(f.evidence)}`;
        if (seen.has(id)) continue;
        if (cond.contains.some((c) => lower(f.value).includes(c))) {
          seen.add(id);
          out.push({ ...f, key: rule.key, value: rule.value });
        }
      }
    }
  }
  return out;
}

/** Finds the part of an item whose label contains one of the given fragments. */
function findPart(item: Item, fragments: string[], partId?: string): Part | undefined {
  if (partId) return (item.parts ?? []).find((p) => p.id === partId);
  return (item.parts ?? []).find((p) => fragments.some((f) => squash(partLabel(p)).includes(squash(f))));
}

/** Resolves one fact value to a part of the item, or reports that it matches no option. */
function resolve(item: Item, choice: Choice, value: unknown): { part?: Part; raw: string } {
  const raw = String(value);
  if (choice.ranges && typeof value === "number") {
    const range = choice.ranges.find((r) => r.below === undefined || value < r.below);
    return { part: range && findPart(item, range.part), raw };
  }
  // Short tokens such as "no" or "pv" must match exactly, or "unknown" would read as "no".
  const entry = (choice.map ?? []).find((m) => m.when.some((w) => lower(raw) === w || (w.length > 2 && lower(raw).includes(w))));
  const found = entry && findPart(item, entry.part, entry.partId);
  if (found || !choice.fallbackMap) return { part: found, raw };
  const fb = choice.fallbackMap.find((m) => m.when.some((w) => lower(raw) === w || (w.length > 2 && lower(raw).includes(w))));
  return { part: fb && findPart(item, fb.part), raw };
}

type Candidate = { part?: Part; raw: string; fact: Fact; learnedEvidence?: Evidence };

function candidatesFor(item: Item, choice: Choice, facts: Fact[], learnedRules: LearnedRule[] = []): Candidate[] {
  const out: Candidate[] = [];
  for (const fact of facts.filter((f) => f.key === choice.fact)) {
    const values = Array.isArray(fact.value) ? fact.value : [fact.value];
    for (const v of values) {
      const resolved = resolve(item, choice, v);
      const learned = learnedRules.find(r => r.itemId === item.id && String(v).toLowerCase().includes(r.phrase.toLowerCase()));
      if (learned && item.parts) {
        resolved.part = item.parts.find(p => p.id === learned.option) ?? resolved.part;
        out.push({ ...resolved, fact, learnedEvidence: { type: "human", ref: learned.evidenceQuote } as Evidence });
      } else {
        out.push({ ...resolved, fact });
      }
    }
  }
  return out;
}

function uniqueEvidence(list: Evidence[]): Evidence[] {
  const seen = new Set<string>();
  return list.filter((e) => {
    const k = JSON.stringify(e);
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

function base(item: Item): Pick<FilledItem, "title" | "type"> {
  return { title: item.title ?? item.id, type: item.type };
}

/** One option out of several. Only distinct sources with different normalised values make a conflict. */
function answerRadio(item: Item, choice: Choice, facts: Fact[], threshold: number, learnedRules: LearnedRule[] = []): FilledItem {
  const rawCands = candidatesFor(item, choice, facts, learnedRules);
  if (rawCands.length === 0) return { ...base(item), value: null, status: "missing", evidence: [], mapping: choice.id };
  const bySource = new Map<string, Candidate>();
  for (const c of rawCands) {
    const sid = sourceId(c.fact.evidence);
    const prev = bySource.get(sid);
    if (!prev || (Boolean(c.part) && !prev.part) || (Boolean(c.part) === Boolean(prev.part) && c.fact.confidence > prev.fact.confidence)) {
      bySource.set(sid, c);
    }
  }
  const rawValues = [...bySource.values()];
  // A general term that is wholly contained inside a specific mapped observation (e.g. "concrete tiles" vs "Frankfurt pan concrete tiles") is agreement, not a conflict.
  const cands = rawValues.map((c) => {
    const specific = rawValues.find((sp) => {
      if (sp === c || !sp.part) return false;
      if (c.part && c.part.id === sp.part.id) return false;
      const cContainedInSp = isGeneralContainedInSpecific(c.raw, sp.raw, partLabel(sp.part));
      const spContainedInC = c.part ? isGeneralContainedInSpecific(sp.raw, c.raw, partLabel(c.part)) : false;
      return cContainedInSp && (!spContainedInC || !c.part);
    });
    return specific ? { ...c, part: specific.part } : c;
  });
  const evidence = uniqueEvidence(cands.flatMap((c) => c.learnedEvidence ? [c.fact.evidence, c.learnedEvidence] : [c.fact.evidence]));
  const targets = new Set(cands.map((c) => (c.part ? c.part.id : `unmapped:${lower(c.raw)}`)));
  const real = cands.filter((c) => c.part);
  const best = (list: Candidate[]) => [...list].sort((a, b) => b.fact.confidence - a.fact.confidence)[0];
  if (cands.length >= 2 && targets.size > 1) {
    const pick = best(real.filter((c) => c.fact.source === "photo")) ?? best(real);
    const said = cands.map((c) => `${c.fact.source}: ${c.raw}`).join("; ");
    return {
      ...base(item), value: pick?.part ? partLabel(pick.part) : null, partIds: pick?.part ? [pick.part.id] : [],
      status: "conflict", evidence, confidence: pick?.fact.confidence, reason: `Sources disagree (${said}).`, mapping: choice.id,
    };
  }
  if (real.length === 0) {
    return { ...base(item), value: null, status: "needs human", evidence, reason: `"${cands[0].raw}" does not match any option.`, mapping: choice.id };
  }
  const top = best(real);
  const allHedged = real.every((c) => c.fact.hedged);
  const sure = top.fact.confidence >= threshold && !allHedged;
  return {
    ...base(item), value: partLabel(top.part!), partIds: [top.part!.id], status: sure ? "filled" : "needs human", evidence,
    confidence: top.fact.confidence, reason: sure ? undefined : allHedged ? "The only source is a guess." : "Low confidence in the only source.", mapping: choice.id,
  };
}

/** All options that apply. Each chosen option needs its own evidence. */
function answerCheckbox(item: Item, choice: Choice, facts: Fact[], threshold: number, learnedRules: LearnedRule[] = []): FilledItem {
  const real = candidatesFor(item, choice, facts, learnedRules).filter((c) => c.part);
  if (real.length === 0) return { ...base(item), value: [], partIds: [], status: "missing", evidence: [], mapping: choice.id };
  const byPart = new Map<string, Candidate[]>();
  for (const c of real) byPart.set(c.part!.id, [...(byPart.get(c.part!.id) ?? []), c]);
  const parts = (item.parts ?? []).filter((p) => byPart.has(p.id));
  const confidences = parts.map((p) => Math.max(...byPart.get(p.id)!.map((c) => c.fact.confidence)));
  const confidence = Math.min(...confidences);
  return {
    ...base(item), value: parts.map(partLabel), partIds: parts.map((p) => p.id), status: confidence >= threshold ? "filled" : "needs human",
    evidence: uniqueEvidence(real.flatMap((c) => c.learnedEvidence ? [c.fact.evidence, c.learnedEvidence] : [c.fact.evidence])), confidence, reason: confidence >= threshold ? undefined : "Low confidence in a source.", mapping: choice.id,
  };
}

function needsReadableMeter(text: string): boolean {
  return /readable\b.*\b(meter|number|reading)|\bmeter\s+(?:1\.8\.0|2\.8\.0|number|reading)/i.test(text);
}

function hasReadableMeter(p: Photo): boolean {
  return p.obs.observations.some((o) => (o.fact === "meter_number" || o.fact === "meter_reading_kwh") && String(o.value ?? "").trim() !== "");
}

function matchesSlotOverride(file: string, itemId: string, partId: string, slotOverrides?: Record<string, string>): boolean {
  if (!slotOverrides) return false;
  const baseName = file.split("/").pop() ?? file;
  const target = slotOverrides[file] ?? slotOverrides[baseName];
  if (!target) return false;
  return target === `${itemId}:${partId}` || target === partId;
}

function hasAnySlotOverride(file: string, slotOverrides?: Record<string, string>): boolean {
  if (!slotOverrides) return false;
  const baseName = file.split("/").pop() ?? file;
  return Boolean(slotOverrides[file] || slotOverrides[baseName]);
}

/** Upload slots. Usable photos go to the first slot whose title matches their category. */
function answerImage(item: Item, photos: Photo[], mapping: Mapping, taken: Set<string>, template: TemplateMap | null, slotOverrides?: Record<string, string>, unperceived: string[] = []): FilledItem {
  const slots: Record<string, string[]> = {};
  const files: string[] = [];
  const byFile = new Map(photos.map((p) => [p.file, p]));
  const unreadableParts: Part[] = [];
  for (const part of item.parts ?? []) {
    const text = `${item.title ?? ""} ${partLabel(part)}`;
    const own = template?.slots.find((s) => s.item === item.id && s.part === part.id && s.category);
    const rule = own ? { category: own.category as string } : mapping.slots.find((s) => titleHas(text, s.titles));
    const max = part.maxAttachments ?? 50;
    const wantsMeter = needsReadableMeter(text);
    const manualPerceived = photos.filter((p) => matchesSlotOverride(p.file, item.id, part.id, slotOverrides) && !taken.has(`${item.id}:${p.file}`));
    const manualOffline: Photo[] = !wantsMeter
      ? unperceived
          .filter((f) => !byFile.has(f) && matchesSlotOverride(f, item.id, part.id, slotOverrides) && !taken.has(`${item.id}:${f}`))
          .map((f) => ({ file: f, obs: { category: "other", observations: [], quality: { blur: false, usable: true } } }))
      : [];
    const manual = [...manualPerceived, ...manualOffline];
    let fit = rule ? photos.filter((p) => !hasAnySlotOverride(p.file, slotOverrides) && p.obs.quality?.usable && p.obs.category === rule.category && !taken.has(`${item.id}:${p.file}`)) : [];
    if (wantsMeter) fit = [...fit].sort((a, b) => Number(hasReadableMeter(b)) - Number(hasReadableMeter(a)));
    slots[part.id] = [...manual, ...fit].slice(0, max).map((p) => p.file);
    for (const f of slots[part.id]) { taken.add(`${item.id}:${f}`); files.push(f); }
    if (wantsMeter && slots[part.id].length > 0 && !slots[part.id].some((f) => { const p = byFile.get(f); return p && hasReadableMeter(p); })) {
      unreadableParts.push(part);
    }
  }
  const emptyRequired = (item.parts ?? []).filter((p) => (p as { required?: boolean }).required !== false && slots[p.id].length === 0);
  const status = files.length === 0 ? "missing" : emptyRequired.length || unreadableParts.length ? "needs human" : "filled";
  const reason = status !== "needs human"
    ? undefined
    : emptyRequired.length
      ? `No usable photo yet for: ${emptyRequired.map(partLabel).join(", ")}.`
      : "Photo attached, but no meter number or reading could be read from it.";
  return {
    ...base(item), value: files, slots, status,
    evidence: files.map((f) => ({ type: "photo", ref: f }) as Evidence), confidence: files.length ? 0.8 : undefined,
    reason,
  };
}

function parseNumeric(v: unknown): number | null {
  const m = String(v).match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

/** A short written answer from facts matching a freetext rule. Detects numeric and scalar conflicts rather than joining competing values. */
function answerFreetext(item: Item, facts: Fact[], mapping: Mapping, threshold: number): FilledItem {
  const rule = mapping.freetext.find((f) => titleHas(item.title, f.titles));
  if (!rule) return { ...base(item), value: null, status: "missing", evidence: [] };
  if (rule.fact === "note") return { ...base(item), value: null, status: "missing", evidence: [], mapping: rule.id };
  const raw = facts.filter((f) => f.key === rule.fact);
  if (raw.length === 0) return { ...base(item), value: null, status: "missing", evidence: [], mapping: rule.id };
  const bySource = new Map<string, Fact>();
  for (const f of raw) {
    const sid = sourceId(f.evidence);
    const prev = bySource.get(sid);
    if (!prev || f.confidence > prev.confidence) bySource.set(sid, f);
  }
  const cands = [...bySource.values()];
  const evidence = uniqueEvidence(cands.map((c) => c.evidence));
  if (rule.multiple) {
    const vals = [...new Set(raw.map((c) => String(c.value).trim()).filter(Boolean))];
    const minConf = Math.min(...raw.map((c) => c.confidence));
    const anyHedged = raw.some((c) => c.hedged);
    const sure = minConf >= threshold && !anyHedged;
    return {
      ...base(item), value: vals.join(", "), status: sure ? "filled" : "needs human", evidence: uniqueEvidence(raw.map((c) => c.evidence)), confidence: minConf,
      reason: sure ? undefined : anyHedged ? "Contains a guess from the conversation." : "Low confidence in a source.", mapping: rule.id,
    };
  }
  const top = [...cands].sort((a, b) => b.confidence - a.confidence)[0];
  if (rule.tolerance !== undefined) {
    const nums = cands.map((c) => parseNumeric(c.value)).filter((n): n is number => n !== null);
    if (cands.length >= 2 && nums.length >= 2 && Math.max(...nums) - Math.min(...nums) > rule.tolerance) {
      const said = cands.map((c) => `${c.source}: ${c.value}`).join("; ");
      return {
        ...base(item), value: String(top.value), status: "conflict", evidence, confidence: top.confidence,
        reason: `Sources disagree (${said}).`, mapping: rule.id,
      };
    }
  } else {
    const nonSubsumed = cands.filter((c) => !cands.some((sp) =>
      sp !== c &&
      isGeneralContainedInSpecific(String(c.value), String(sp.value)) &&
      !isGeneralContainedInSpecific(String(sp.value), String(c.value)),
    ));
    const distinct = [...new Set((nonSubsumed.length ? nonSubsumed : cands).map((c) => lower(String(c.value).trim())))];
    if (cands.length >= 2 && distinct.length > 1) {
      if (rule.fact === "meter_number" && facts.some((f) => f.key === "meters_merge" && f.value === true)) {
        const vals = [...new Set(cands.map((c) => String(c.value).trim()))];
        return {
          ...base(item), value: vals[0], status: "needs human", evidence, confidence: top.confidence,
          reason: `Multiple meter numbers were recorded (${vals.join(", ")}); confirm the main meter.`, mapping: rule.id,
        };
      }
      const said = cands.map((c) => `${c.source}: ${c.value}`).join("; ");
      return {
        ...base(item), value: String(top.value), status: "conflict", evidence, confidence: top.confidence,
        reason: `Sources disagree (${said}).`, mapping: rule.id,
      };
    }
    const agreedTop = [...(nonSubsumed.length ? nonSubsumed : cands)].sort((a, b) => b.confidence - a.confidence)[0];
    if (agreedTop && agreedTop !== top) {
      const allHedged = cands.every((c) => c.hedged);
      const sure = agreedTop.confidence >= threshold && !allHedged;
      return {
        ...base(item), value: String(agreedTop.value), status: sure ? "filled" : "needs human", evidence, confidence: agreedTop.confidence,
        reason: sure ? undefined : allHedged ? "The only source is a guess." : "Low confidence in the only source.", mapping: rule.id,
      };
    }
  }
  const allHedged = cands.every((c) => c.hedged);
  const sure = top.confidence >= threshold && !allHedged;
  return {
    ...base(item), value: String(top.value), status: sure ? "filled" : "needs human", evidence, confidence: top.confidence,
    reason: sure ? undefined : allHedged ? "The only source is a guess." : "Low confidence in the only source.", mapping: rule.id,
  };
}

/** Routes each free-text note to the single matching topic field, or to a generic notes box if none matches. */
function routeNotes(
  noteSlots: { item: Item; rule: FreetextRule }[],
  items: Record<string, FilledItem>,
  facts: Fact[],
  overrides: Record<string, unknown>,
  threshold: number,
): void {
  const active = noteSlots.filter((s) => !(s.item.id in overrides));
  if (active.length === 0) return;
  const notes = facts.filter((f) => f.key === "note");
  const topicSlots = active.filter((s) => s.rule.topics && s.rule.topics.length > 0);
  const fallback = active.find((s) => !s.rule.topics || s.rule.topics.length === 0);
  const buckets = new Map<string, Fact[]>(active.map((s) => [s.item.id, []]));
  for (const note of notes) {
    const text = lower(note.value);
    let bestSlot: { item: Item; rule: FreetextRule } | undefined;
    let bestScore = 0;
    for (const slot of topicSlots) {
      const matches = slot.rule.topics!.filter((t) => text.includes(t)).length;
      if (matches > bestScore) { bestScore = matches; bestSlot = slot; }
    }
    const target = bestSlot ?? fallback;
    if (target) buckets.get(target.item.id)!.push(note);
  }
  for (const slot of active) {
    const list = buckets.get(slot.item.id)!;
    if (list.length === 0) {
      items[slot.item.id] = { ...base(slot.item), value: null, status: "missing", evidence: [], mapping: slot.rule.id };
      continue;
    }
    const confidence = Math.min(...list.map((n) => n.confidence));
    const anyHedged = list.some((n) => n.hedged);
    const sure = confidence >= threshold && !anyHedged;
    items[slot.item.id] = {
      ...base(slot.item),
      value: list.map((n) => String(n.value)).join(" "),
      status: sure ? "filled" : "needs human",
      evidence: uniqueEvidence(list.map((n) => n.evidence)),
      confidence,
      reason: sure ? undefined : confidence < threshold ? "Low confidence in a source." : "Contains an estimate from the conversation.",
      mapping: slot.rule.id,
    };
  }
}

/** Applies a person's correction on top of what the pipeline proposed. */
function applyOverride(item: Item, proposed: FilledItem, override: unknown): FilledItem {
  const wanted = (Array.isArray(override) ? override : [override]).map(lower);
  const parts = (item.parts ?? []).filter((p) => wanted.includes(lower(partLabel(p))) || wanted.includes(lower(p.id)));
  const human: Evidence = { type: "human", ref: "correction" };
  const value = item.type === "Checkbox" ? parts.map(partLabel) : item.type === "Radio" ? (parts[0] ? partLabel(parts[0]) : String(override)) : (override as string);
  return { ...proposed, value, partIds: parts.map((p) => p.id), status: "filled", evidence: [...proposed.evidence, human], confidence: 1, reason: "Set by a person." };
}

/** Runs stage 3 over the whole checklist, in display order. */
export function reconcile(
  visit: Visit,
  mapping: Mapping,
  overrides: Record<string, unknown> = {},
  template: TemplateMap | null = null,
  slotOverrides?: Record<string, string>
): { items: Record<string, FilledItem>; order: string[]; facts: Fact[] } {
  const facts = withDerived(visit.facts, mapping);
  const items: Record<string, FilledItem> = {};
  const order: string[] = [];
  const taken = new Set<string>();
  const threshold = mapping.needs_human_below;
  const learnedRules = loadLearnedRules().filter(r => r.active);
  const noteSlots: { item: Item; rule: FreetextRule }[] = [];
  walk(visit.checklist, (item, _path, blockName, segmentName) => {
    let out: FilledItem;
    const own = template?.choices.find((c) => c.item === item.id && c.fact);
    const fallbackChoice = own ? mapping.choices.find((c) => c.fact === own.fact) : undefined;
    const rangeFallback = fallbackChoice?.ranges;
    const choice: Choice | undefined = own
      ? { id: `template:${own.fact}`, titles: [], types: [item.type], fact: own.fact as string, ...(rangeFallback ? { ranges: rangeFallback } : {}), ...(fallbackChoice?.map ? { fallbackMap: fallbackChoice.map } : {}), map: own.parts.map((p) => ({ when: p.when.map(lower), part: [], partId: p.part })) }
      : mapping.choices.find((c) => c.types.includes(item.type) && titleHas(item.title, c.titles));
    if (item.type === "Signature") out = { ...base(item), value: null, status: "needs human", evidence: [], reason: "A person signs." };
    else if (item.type === "Image") out = answerImage(item, visit.photos, mapping, taken, template, slotOverrides, visit.unperceived ?? []);
    else if (item.type === "Freetext") {
      const fRule = mapping.freetext.find((f) => titleHas(item.title, f.titles));
      if (fRule?.fact === "note") noteSlots.push({ item, rule: fRule });
      out = answerFreetext(item, facts, mapping, threshold);
    } else if (!choice) out = { ...base(item), value: item.type === "Checkbox" ? [] : null, status: "missing", evidence: [], reason: "No source answers this item yet." };
    else out = item.type === "Checkbox" ? answerCheckbox(item, choice, facts, threshold, learnedRules) : answerRadio(item, choice, facts, threshold, learnedRules);
    if (item.id in overrides) out = applyOverride(item, out, overrides[item.id]);
    out.block = blockName;
    out.segment = segmentName;
    items[item.id] = out;
    order.push(item.id);
    return item.type === "Image" ? Object.entries(out.slots ?? {}).filter(([, f]) => f.length).map(([id]) => id) : out.partIds ?? [];
  });
  routeNotes(noteSlots, items, facts, overrides, threshold);
  return { items, order, facts };
}
