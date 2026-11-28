/**
 * Stage 3, Reconcile. Plain code, no model call. For each visible checklist item it
 * gathers the facts that can answer it, decides a value and a status, and keeps every
 * source as evidence. It never fills an item without evidence and never writes a value
 * that is not one of the item's options.
 */
import { partLabel, walk } from "./checklist.ts";
import type { Evidence, Fact, FilledItem, Item, Part, Photo, Visit } from "./types.ts";

type MapEntry = { when: string[]; part: string[]; partId?: string };
type Range = { below?: number; part: string[] };
type Choice = { id: string; titles: string[]; types: string[]; fact: string; map?: MapEntry[]; ranges?: Range[] };
type Derived = { key: string; value: unknown; when_any: { fact: string; contains: string[] }[] };
/** A template's own mapping, written once by the Map stage. It takes precedence over title keywords. */
export type TemplateMap = { choices: { item: string; fact: string | null; parts: { part: string; when: string[] }[] }[]; slots: { item: string; part: string; category: string | null }[] };

export type Mapping = {
  needs_human_below: number;
  derived: Derived[];
  choices: Choice[];
  freetext: { id: string; titles: string[]; fact: string }[];
  slots: { category: string; titles: string[] }[];
};

const squash = (s: unknown) => String(s).toLowerCase().replace(/\s+/g, "");
const lower = (s: unknown) => String(s).toLowerCase();
const titleHas = (title: string | undefined, needles: string[]) => needles.some((n) => lower(title ?? "").includes(n));

/** Adds facts that follow from others, such as "outdated" from "wooden board". Each keeps its source's evidence. */
export function withDerived(facts: Fact[], mapping: Mapping): Fact[] {
  const out = [...facts];
  for (const rule of mapping.derived) {
    for (const cond of rule.when_any) {
      for (const f of facts) {
        if (f.key !== cond.fact) continue;
        if (cond.contains.some((c) => lower(f.value).includes(c))) out.push({ ...f, key: rule.key, value: rule.value });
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
  return { part: entry && findPart(item, entry.part, entry.partId), raw };
}

type Candidate = { part?: Part; raw: string; fact: Fact };

function candidatesFor(item: Item, choice: Choice, facts: Fact[]): Candidate[] {
  const out: Candidate[] = [];
  for (const fact of facts.filter((f) => f.key === choice.fact)) {
    const values = Array.isArray(fact.value) ? fact.value : [fact.value];
    for (const v of values) out.push({ ...resolve(item, choice, v), fact });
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

/** One option out of several. Sources that disagree make a conflict, with the photo-based value proposed. */
function answerRadio(item: Item, choice: Choice, facts: Fact[], threshold: number): FilledItem {
  const cands = candidatesFor(item, choice, facts);
  if (cands.length === 0) return { ...base(item), value: null, status: "missing", evidence: [], mapping: choice.id };
  const evidence = uniqueEvidence(cands.map((c) => c.fact.evidence));
  const targets = new Set(cands.map((c) => (c.part ? c.part.id : `unmapped:${lower(c.raw)}`)));
  const real = cands.filter((c) => c.part);
  const best = (list: Candidate[]) => [...list].sort((a, b) => b.fact.confidence - a.fact.confidence)[0];
  if (targets.size > 1) {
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
function answerCheckbox(item: Item, choice: Choice, facts: Fact[], threshold: number): FilledItem {
  const real = candidatesFor(item, choice, facts).filter((c) => c.part);
  if (real.length === 0) return { ...base(item), value: [], partIds: [], status: "missing", evidence: [], mapping: choice.id };
  const byPart = new Map<string, Candidate[]>();
  for (const c of real) byPart.set(c.part!.id, [...(byPart.get(c.part!.id) ?? []), c]);
  const parts = (item.parts ?? []).filter((p) => byPart.has(p.id));
  const confidences = parts.map((p) => Math.max(...byPart.get(p.id)!.map((c) => c.fact.confidence)));
  const confidence = Math.min(...confidences);
  return {
    ...base(item), value: parts.map(partLabel), partIds: parts.map((p) => p.id), status: confidence >= threshold ? "filled" : "needs human",
    evidence: uniqueEvidence(real.map((c) => c.fact.evidence)), confidence, reason: confidence >= threshold ? undefined : "Low confidence in a source.", mapping: choice.id,
  };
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
function answerImage(item: Item, photos: Photo[], mapping: Mapping, taken: Set<string>, template: TemplateMap | null, slotOverrides?: Record<string, string>): FilledItem {
  const slots: Record<string, string[]> = {};
  const files: string[] = [];
  for (const part of item.parts ?? []) {
    const text = `${item.title ?? ""} ${partLabel(part)}`;
    const own = template?.slots.find((s) => s.item === item.id && s.part === part.id && s.category);
    const rule = own ? { category: own.category as string } : mapping.slots.find((s) => titleHas(text, s.titles));
    const max = part.maxAttachments ?? 50;
    const manual = photos.filter((p) => matchesSlotOverride(p.file, item.id, part.id, slotOverrides) && !taken.has(`${item.id}:${p.file}`));
    const fit = rule ? photos.filter((p) => !hasAnySlotOverride(p.file, slotOverrides) && p.obs.quality?.usable && p.obs.category === rule.category && !taken.has(`${item.id}:${p.file}`)) : [];
    const combined = [...manual.map((p) => p.file), ...fit.map((p) => p.file)];
    slots[part.id] = combined.slice(0, max);
    for (const f of slots[part.id]) { taken.add(`${item.id}:${f}`); files.push(f); }
  }
  const emptyRequired = (item.parts ?? []).filter((p) => (p as { required?: boolean }).required !== false && slots[p.id].length === 0);
  const status = files.length === 0 ? "missing" : emptyRequired.length ? "needs human" : "filled";
  return {
    ...base(item), value: files, slots, status,
    evidence: files.map((f) => ({ type: "photo", ref: f }) as Evidence), confidence: files.length ? 0.8 : undefined,
    reason: status === "needs human" ? `No usable photo yet for: ${emptyRequired.map(partLabel).join(", ")}.` : undefined,
  };
}

/** A short written answer, taken from quoted notes only. */
function answerFreetext(item: Item, facts: Fact[], mapping: Mapping, threshold: number): FilledItem {
  const rule = mapping.freetext.find((f) => titleHas(item.title, f.titles));
  const notes = rule ? facts.filter((f) => f.key === rule.fact) : [];
  if (notes.length === 0) return { ...base(item), value: null, status: "missing", evidence: [] };
  const confidence = Math.min(...notes.map((n) => n.confidence));
  return {
    ...base(item), value: notes.map((n) => String(n.value)).join(" "), status: confidence >= threshold ? "filled" : "needs human",
    evidence: uniqueEvidence(notes.map((n) => n.evidence)), confidence, mapping: rule!.id,
  };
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
  walk(visit.checklist, (item) => {
    let out: FilledItem;
    const own = template?.choices.find((c) => c.item === item.id && c.fact);
    const choice: Choice | undefined = own
      ? { id: `template:${own.fact}`, titles: [], types: [item.type], fact: own.fact as string, map: own.parts.map((p) => ({ when: p.when.map(lower), part: [], partId: p.part })) }
      : mapping.choices.find((c) => c.types.includes(item.type) && titleHas(item.title, c.titles));
    if (item.type === "Signature") out = { ...base(item), value: null, status: "needs human", evidence: [], reason: "A person signs." };
    else if (item.type === "Image") out = answerImage(item, visit.photos, mapping, taken, template, slotOverrides);
    else if (item.type === "Freetext") out = answerFreetext(item, facts, mapping, threshold);
    else if (!choice) out = { ...base(item), value: item.type === "Checkbox" ? [] : null, status: "missing", evidence: [], reason: "No source answers this item yet." };
    else out = item.type === "Checkbox" ? answerCheckbox(item, choice, facts, threshold) : answerRadio(item, choice, facts, threshold);
    if (item.id in overrides) out = applyOverride(item, out, overrides[item.id]);
    items[item.id] = out;
    order.push(item.id);
    return item.type === "Image" ? Object.entries(out.slots ?? {}).filter(([, f]) => f.length).map(([id]) => id) : out.partIds ?? [];
  });
  return { items, order, facts };
}
