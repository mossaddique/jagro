/**
 * Stage 5, Flag. Plain code, no model call. Evaluates the rules in config/rules.json over
 * the facts, the photos and the reconciled items, and returns flags for the planner.
 */
import type { Evidence, Fact, FilledItem, Flag, Photo } from "./types.ts";

type Cond = {
  fact?: string; contains?: string[]; equals?: unknown; below?: number; exists?: boolean; includes_none_of?: string[]; from?: "photo" | "transcript";
  no_usable_photo?: string; unusable_photo?: boolean; each_conflict?: boolean; any?: Cond[]; all?: Cond[];
};
export type Rule = { id: string; level: Flag["level"]; topic: string; when: Cond; text: string; source?: string };
type Ctx = { facts: Fact[]; photos: Photo[]; items: Record<string, FilledItem> };
type Hit = { evidence: Evidence[]; values: string[] } | null;

const lower = (v: unknown) => String(v).toLowerCase();
const flat = (v: unknown) => (Array.isArray(v) ? v : [v]);

/** Evaluates one condition. Returns the evidence that made it true, or null. */
function test(cond: Cond, ctx: Ctx): Hit {
  if (cond.any) {
    const hits = cond.any.map((c) => test(c, ctx)).filter(Boolean) as NonNullable<Hit>[];
    return hits.length ? { evidence: hits.flatMap((h) => h.evidence), values: hits.flatMap((h) => h.values) } : null;
  }
  if (cond.all) {
    const hits = cond.all.map((c) => test(c, ctx));
    if (hits.some((h) => !h)) return null;
    return { evidence: hits.flatMap((h) => h!.evidence), values: hits.flatMap((h) => h!.values) };
  }
  if (cond.no_usable_photo) {
    const has = ctx.photos.some((p) => p.obs.quality?.usable && p.obs.category === cond.no_usable_photo);
    return has ? null : { evidence: [{ type: "checklist", ref: `No usable photo in category ${cond.no_usable_photo}` }], values: [] };
  }
  if (cond.unusable_photo) {
    const bad = ctx.photos.filter((p) => !p.obs.quality?.usable);
    return bad.length ? { evidence: bad.map((p) => ({ type: "photo", ref: p.file }) as Evidence), values: bad.map((p) => p.file) } : null;
  }
  if (cond.fact) {
    const pool = ctx.facts.filter((f) => f.key === cond.fact && (!cond.from || f.source === cond.from));
    if (pool.length === 0) return null;
    let hits = pool;
    if (cond.contains) hits = pool.filter((f) => flat(f.value).some((v) => cond.contains!.some((c) => lower(v).includes(c))));
    else if (cond.equals !== undefined) hits = pool.filter((f) => f.value === cond.equals);
    else if (cond.below !== undefined) hits = pool.filter((f) => typeof f.value === "number" && f.value < cond.below!);
    else if (cond.includes_none_of) {
      const any = pool.some((f) => flat(f.value).some((v) => cond.includes_none_of!.some((c) => lower(v).includes(c))));
      hits = any ? [] : pool;
    }
    if (hits.length === 0) return null;
    return { evidence: hits.map((f) => f.evidence), values: [...new Set(hits.flatMap((f) => flat(f.value).map(String)))] };
  }
  return null;
}

function unique(list: Evidence[]): Evidence[] {
  const seen = new Set<string>();
  return list.filter((e) => (seen.has(JSON.stringify(e)) ? false : (seen.add(JSON.stringify(e)), true)));
}

/** Runs every rule. A rule with `each_conflict` yields one flag per item in conflict. */
export function flag(rules: Rule[], ctx: Ctx): Flag[] {
  const out: Flag[] = [];
  for (const rule of rules) {
    if (rule.when.each_conflict) {
      for (const item of Object.values(ctx.items)) {
        if (item.status !== "conflict") continue;
        const kinds = new Set(item.evidence.map((e) => e.type));
        const text = kinds.has("photo") && kinds.has("transcript")
          ? rule.text.replace("{title}", item.title)
          : kinds.has("photo")
            ? `The photos disagree on "${item.title}". See the item for every source.`
            : `Different statements in the conversation disagree on "${item.title}". See the item for every source.`;
        out.push({ level: rule.level, topic: rule.topic, text, evidence: item.evidence, rule: rule.id, source: rule.source });
      }
      continue;
    }
    const hit = test(rule.when, ctx);
    if (!hit) continue;
    const text = rule.text.replace("{values}", hit.values.join(", ")).replace("{files}", hit.values.join(", "));
    out.push({ level: rule.level, topic: rule.topic, text, evidence: unique(hit.evidence), rule: rule.id, source: rule.source });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
