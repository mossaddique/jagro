/**
 * Runs the pipeline for one visit and returns the filled checklist.
 *
 * Stages 0, 1, 2 and 4 call a model only for what is not cached yet, and only when a
 * provider can be reached. Stages 3 and 5 are code and always run.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countCacheHit, endpointFor, getUsage, type Stage } from "../../providers/src/index.ts";
import { flag, type Rule } from "./flags.ts";
import { reconcile, type Mapping } from "./reconcile.ts";
import type { Filled, Usage } from "./types.ts";
import { listen, mapTemplate, perceive, readTemplateMapping, verify } from "./stages.ts";
import { loadVisit } from "./visit.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function loadConfig(): { mapping: Mapping; rules: Rule[] } {
  const read = (name: string) => JSON.parse(readFileSync(join(ROOT, "config", name), "utf8"));
  return { mapping: read("mapping.json"), rules: read("rules.json").rules };
}

/** Calls made by this run only. The provider's own counters keep running for the daily cap. */
function sinceStart(start: Usage): Usage {
  const now = getUsage();
  return { model_calls: now.model_calls - start.model_calls, search_calls: now.search_calls - start.search_calls, cache_hits: now.cache_hits - start.cache_hits };
}

/**
 * Fills the checklist of the visit in `dir`. `overrides` are a person's corrections, by
 * item id. With `offline`, or when no provider can be reached, only cached stage outputs
 * are used and no outside call is made.
 */
export async function fill(dir: string, opts: { offline?: boolean; overrides?: Record<string, unknown>; map?: boolean } = {}): Promise<Filled> {
  const { mapping, rules } = loadConfig();
  const start = getUsage();
  let visit = loadVisit(dir);
  const stages: Record<string, string> = {};
  const can = (stage: Stage) => (opts.offline ? { ok: false as const, reason: "offline run" } : endpointFor(stage));

  const seeing = can("perceive");
  if (visit.unperceived.length && seeing.ok) {
    for (const file of visit.unperceived) await perceive(dir, file);
    stages.perceive = `${visit.unperceived.length} photos read now (${seeing.mode}), ${visit.photos.length} from cache`;
  } else if (visit.unperceived.length) {
    stages.perceive = `${visit.photos.length} photos from cache; ${visit.unperceived.length} not read (${visit.unperceived.join(", ")}): ${seeing.ok ? "" : seeing.reason}`;
  } else stages.perceive = `${visit.photos.length} photos from cache`;

  const hearing = can("listen");
  if (visit.transcript && !visit.hasFacts && hearing.ok) {
    const out = await listen(dir, visit.transcript);
    stages.listen = `${out.sent} of ${visit.transcript.segments.length} segments sent (${hearing.mode}); ${out.facts.length} facts kept, ${out.dropped} dropped for a quote that was not in its segment`;
  } else if (visit.transcript && !visit.hasFacts) stages.listen = `transcript not read: ${hearing.ok ? "" : hearing.reason}`;
  else stages.listen = visit.hasFacts ? "facts from cache" : "no transcript";

  let template = readTemplateMapping(dir);
  const mapper = can("map");
  if (!template && opts.map && mapper.ok) { template = await mapTemplate(dir, visit.checklist); stages.map = `template mapped now (${mapper.mode})`; }
  else stages.map = template ? "template mapping from cache" : "title keywords from config/mapping.json";

  visit = loadVisit(dir);
  countCacheHit(visit.photos.length + (visit.hasFacts ? 1 : 0));
  const overrides = opts.overrides ?? {};
  const { items, order, facts } = reconcile(visit, mapping, overrides, template);
  stages.reconcile = `${order.length} items`;

  const checker = can("verify");
  if (checker.ok) stages.verify = `${await verify(dir, items)} answers downgraded (${checker.mode})`;
  else stages.verify = `skipped: ${checker.reason}`;

  const flags = flag(rules, { facts, photos: visit.photos, items });
  stages.flag = `${flags.length} flags`;
  return { visit: dir, checklist: visit.checklist.name ?? "checklist", items, order, flags, overrides, stages, usage: sinceStart(start) };
}
