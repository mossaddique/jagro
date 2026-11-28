/**
 * Scores filled checklists against expected answers. Each visit folder under the given
 * directory holds an `expected.json`: {"items": {id: {"value", "status"}}, "flags": [topic, ...]}.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { endpointFor } from "../../providers/src/index.ts";
import { fill, loadConfig } from "./fill.ts";
import { loadVisit } from "./visit.ts";

const norm = (v: unknown) => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]).map((x) => String(x).toLowerCase()).sort().join("|");

export type Score = {
  visits: number; items: number; correct_value: number; correct_status: number;
  conflicts_planted: number; conflicts_found: number; flags_expected: number; flags_found: number; flags_extra: number;
  filled_without_evidence: number; model_calls: number; failures: { visit: string; item: string; expected: unknown; got: unknown }[];
};

/** Runs the pipeline on every visit that has an expected.json and compares. */
export async function score(dir: string, opts: { live?: boolean } = {}): Promise<Score> {
  const s: Score = { visits: 0, items: 0, correct_value: 0, correct_status: 0, conflicts_planted: 0, conflicts_found: 0, flags_expected: 0, flags_found: 0, flags_extra: 0, filled_without_evidence: 0, model_calls: 0, failures: [] };
  const liveReady = opts.live && endpointFor("perceive").ok;
  const { mapping } = loadConfig();
  for (const name of readdirSync(dir).sort()) {
    const visit = join(dir, name);
    const expPath = join(visit, "expected.json");
    if (!existsSync(expPath)) continue;
    const exp = JSON.parse(readFileSync(expPath, "utf8"));
    let got;
    if (liveReady) {
      const v = loadVisit(visit);
      const photosDir = join(visit, "photos");
      const hasRawPhotos = existsSync(photosDir) && readdirSync(photosDir).some((n) => /\.(jpe?g|png|webp|heic)$/i.test(n));
      const isLiveVisit = hasRawPhotos || v.unperceived.length > 0 || Boolean(v.transcript && !v.hasFacts) || existsSync(join(visit, "verified.json"));
      const needsMap = (v.checklist.blocks ?? []).some((b) =>
        (b.segments ?? []).some((seg) =>
          (seg.items ?? []).some(
            (item) =>
              (item.type === "Radio" || item.type === "Checkbox") &&
              !mapping.choices.some((r) => r.types.includes(item.type) && r.titles.some((t) => item.title.toLowerCase().includes(t.toLowerCase())))
          )
        )
      );
      got = await fill(visit, isLiveVisit ? { offline: false, map: needsMap, saveVerified: true } : { offline: true });
    } else {
      got = await fill(visit, { offline: true });
    }
    s.visits += 1;
    s.model_calls += got.usage.model_calls;
    for (const [id, want] of Object.entries<any>(exp.items ?? {})) {
      const item = got.items[id];
      s.items += 1;
      const valueOk = item !== undefined && norm(item.value) === norm(want.value);
      const statusOk = item !== undefined && item.status === want.status;
      if (valueOk) s.correct_value += 1;
      if (statusOk) s.correct_status += 1;
      if (want.status === "conflict") { s.conflicts_planted += 1; if (item?.status === "conflict") s.conflicts_found += 1; }
      if (!valueOk || !statusOk) s.failures.push({ visit: name, item: id, expected: want, got: item ? { value: item.value, status: item.status } : null });
    }
    for (const item of Object.values(got.items)) if ((item.status === "filled" || item.status === "conflict") && item.evidence.length === 0) s.filled_without_evidence += 1;
    const topics = got.flags.map((f) => `${f.topic} ${f.text}`.toLowerCase());
    const wanted: string[] = (exp.flags ?? []).map((t: string) => t.toLowerCase());
    s.flags_expected += wanted.length;
    s.flags_found += wanted.filter((w) => topics.some((t) => t.includes(w))).length;
    s.flags_extra += got.flags.filter((f) => f.level === "high" && !wanted.some((w) => `${f.topic} ${f.text}`.toLowerCase().includes(w))).length;
  }
  return s;
}
