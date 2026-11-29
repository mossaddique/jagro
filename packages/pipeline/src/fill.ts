/**
 * Runs the pipeline for one visit and returns the filled checklist.
 *
 * Stages 0, 1, 2 and 4 call a model only for what is not cached yet, and only when a
 * provider can be reached. Stages 3 and 5 are code and always run.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countCacheHit, endpointFor, getUsage, type Stage } from "../../providers/src/index.ts";
import { flag, type Rule } from "./flags.ts";
import { reconcile, type Mapping } from "./reconcile.ts";
import type { Filled, Usage } from "./types.ts";
import { applyVerifyChecks, listen, mapTemplate, perceive, readTemplateMapping, verify } from "./stages.ts";
import { readCaptureState } from "./photo-quality.ts";
import { loadVisit } from "./visit.ts";
import { logLedgerEvent } from "./ledger.ts";
import { basename } from "node:path";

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
export async function fill(
  dir: string,
  opts: {
    offline?: boolean;
    overrides?: Record<string, unknown>;
    slotOverrides?: Record<string, string>;
    seenFlags?: (number | string)[];
    date?: string;
    map?: boolean;
    saveVerified?: boolean;
  } = {}
): Promise<Filled> {
  const { mapping, rules } = loadConfig();
  const start = getUsage();
  let visit = loadVisit(dir);
  const stages: Record<string, string> = {};
  const can = (stage: Stage) => (opts.offline ? { ok: false as const, reason: "using saved results" } : endpointFor(stage));

  const seeing = can("perceive");
  if (visit.unperceived.length && seeing.ok) {
    for (let i = 0; i < visit.unperceived.length; i += 3) {
      await Promise.all(visit.unperceived.slice(i, i + 3).map((file) => perceive(dir, file)));
    }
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

  let previousFilled: Partial<Filled> | null = null;
  const filledPath = join(dir, "filled.json");
  if (existsSync(filledPath)) {
    try { previousFilled = JSON.parse(readFileSync(filledPath, "utf8")); } catch {}
  }

  const captureState = readCaptureState(dir);
  const overrides = opts.overrides ?? previousFilled?.overrides ?? {};
  const mergedSavedSlots =
    Object.keys(captureState.slotOverrides).length || previousFilled?.slotOverrides
      ? { ...captureState.slotOverrides, ...(previousFilled?.slotOverrides ?? {}) }
      : undefined;
  const slotOverrides = opts.slotOverrides ?? mergedSavedSlots;
  const seenFlags = opts.seenFlags ?? previousFilled?.seenFlags;

  let date = opts.date ?? previousFilled?.date;
  if (!date) {
    const checklistPath = join(dir, "checklist.json");
    if (existsSync(checklistPath)) {
      try { date = statSync(checklistPath).mtime.toISOString().slice(0, 10); } catch {}
    }
  }
  if (!date) date = new Date().toISOString().slice(0, 10);

  const { items, order, facts } = reconcile(visit, mapping, overrides, template, slotOverrides);
  stages.reconcile = `${order.length} items`;

  const checker = can("verify");
  const verifiedPath = join(dir, "verified.json");
  if (checker.ok) stages.verify = `${await verify(dir, items, { saveVerified: opts.saveVerified })} answers downgraded (${checker.mode})`;
  else if (existsSync(verifiedPath)) {
    const saved = JSON.parse(readFileSync(verifiedPath, "utf8")) as { checks?: { item: string; verdict: string; reason: string }[] };
    stages.verify = `${applyVerifyChecks(items, saved.checks ?? [])} answers downgraded (from cache)`;
  } else stages.verify = opts.offline ? "not run, using saved results" : `not run (${checker.reason})`;

  const flags = flag(rules, { facts, photos: visit.photos, items });
  stages.flag = `${flags.length} flags`;

  if (!previousFilled && !process.env.JAGRO_READ_ONLY && !process.env.JAGRO_DEMO_MODE) {
    const visitId = basename(dir);
    for (const itemId of order) {
      const item = items[itemId];
      if (item.type !== "Signature") {
        logLedgerEvent({
          type: "first_fill",
          visitId,
          itemId,
          label: item.title,
          status: item.status,
          wasOpen: item.status === "needs human" || item.status === "conflict" || item.status === "missing",
          value: item.value,
          ts: new Date().toISOString(),
        });
      }
    }
  }

  return {
    visit: dir,
    checklist: visit.checklist.name ?? "checklist",
    items,
    order,
    flags,
    overrides,
    ...(slotOverrides ? { slotOverrides } : {}),
    ...(seenFlags ? { seenFlags } : {}),
    date,
    stages,
    usage: sinceStart(start),
  };
}
