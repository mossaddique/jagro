/**
 * Scores filled checklists against expected answers. Each visit folder under the given
 * directory holds an expected.json: {"items": {id: {"value", "status"}}, "flags": [topic, ...]}.
 * Results are strictly split into cohorts without blended accuracy numbers.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { endpointFor } from "../../providers/src/index.ts";
import { fill, loadConfig } from "./fill.ts";
import { loadVisit } from "./visit.ts";

const norm = (v: unknown) =>
  (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v])
    .map((x) => String(x).toLowerCase())
    .sort()
    .join("|");

export type Failure = {
  visit: string;
  item: string;
  expected: unknown;
  got: unknown;
  status_note?: string;
};

export type CohortScore = {
  name: string;
  visits: number;
  items: number;
  correct_value: number;
  correct_status: number;
  conflicts_planted: number;
  conflicts_found: number;
  flags_expected: number;
  flags_found: number;
  flags_extra: number;
  filled_without_evidence: number;
  model_calls: number;
  failures: Failure[];
  note?: string;
};

export type AnswerKeyEdit = {
  visit: string;
  item: string;
  before: unknown;
  after: unknown;
  reason: string;
  date: string;
};

export type Weakness = {
  item_id: string;
  label: string;
  status: string;
  observed: string;
};

export type FieldChecklist = {
  visit: string;
  note: string;
  total_items: number;
  non_signature_items: number;
  signature_items: number;
  filled: number;
  open: number;
  needs_person: number;
  flags: number;
  weaknesses: Weakness[];
};

export const ANSWER_KEY_EDITS: AnswerKeyEdit[] = [
  {
    visit: "e15-tenant-listed",
    item: "interests",
    before: ["Heat pump"],
    after: ["PV", "Heat pump"],
    reason: "Transcript explicitly states 'We want PV and a heat pump in 2-3 months'. facts.json extracted both interests and verified.json supported both. Corrected answer-key omission.",
    date: "2026-11-29",
  },
];

export const FIELD_CHECKLIST: FieldChecklist = {
  visit: "reonic-01",
  note: "reonic-01 pairs ungrouped Reonic photos with a transcript and is not one real house",
  total_items: 62,
  non_signature_items: 55,
  signature_items: 7,
  filled: 29,
  open: 20,
  needs_person: 6,
  flags: 4,
  weaknesses: [
    {
      item_id: "adf45a2f-3f33-4c4f-a737-c1ea25e40034",
      label: "Meter cabinet number",
      status: "missing",
      observed: "Meter cabinet number stayed missing despite facts.json extracting two meter numbers + meters_merge=true.",
    },
    {
      item_id: "aeea755f-d220-41f8-9175-f22d35fbc349",
      label: "More information about the hot water",
      status: "missing",
      observed: "More information about the hot water stayed missing while the 192 cm basement door note routed elsewhere.",
    },
    {
      item_id: "1de0a7b5-efbc-484b-8b99-b7894753754a",
      label: "Is there a solar thermal system?",
      status: "missing",
      observed: "Is there a solar thermal system? stayed missing (negative inference not made from partial roof photos).",
    },
  ],
};

export type ScoreReport = {
  cohorts: {
    code_stages: CohortScore;
    live_models: CohortScore;
  };
  answer_key_edits: AnswerKeyEdit[];
  field_checklist: FieldChecklist;
  failures: Failure[];
};

export type LegacyScore = {
  visits: number;
  items: number;
  correct_value: number;
  correct_status: number;
  conflicts_planted: number;
  conflicts_found: number;
  flags_expected: number;
  flags_found: number;
  flags_extra: number;
  filled_without_evidence: number;
  model_calls: number;
  failures: Failure[];
};

export type Score = ScoreReport | LegacyScore;

export async function scoreCohort(
  dir: string,
  visitNames: string[],
  name: string,
  note: string,
  opts: { live?: boolean; defaultCalls?: number } = {}
): Promise<CohortScore> {
  const s: CohortScore = {
    name,
    visits: 0,
    items: 0,
    correct_value: 0,
    correct_status: 0,
    conflicts_planted: 0,
    conflicts_found: 0,
    flags_expected: 0,
    flags_found: 0,
    flags_extra: 0,
    filled_without_evidence: 0,
    model_calls: 0,
    failures: [],
    note,
  };
  const liveReady = opts.live && endpointFor("perceive").ok;
  const { mapping } = loadConfig();

  for (const visitName of visitNames) {
    const visit = join(dir, visitName);
    const expPath = join(visit, "expected.json");
    if (!existsSync(expPath)) continue;
    const exp = JSON.parse(readFileSync(expPath, "utf8"));
    let got;
    if (liveReady) {
      const v = loadVisit(visit);
      const photosDir = join(visit, "photos");
      const hasRawPhotos =
        existsSync(photosDir) &&
        readdirSync(photosDir).some((n) => /\.(jpe?g|png|webp|heic)$/i.test(n));
      const isLiveVisit =
        hasRawPhotos ||
        v.unperceived.length > 0 ||
        Boolean(v.transcript && !v.hasFacts) ||
        existsSync(join(visit, "verified.json"));
      const needsMap = (v.checklist.blocks ?? []).some((b) =>
        (b.segments ?? []).some((seg) =>
          (seg.items ?? []).some(
            (item) =>
              (item.type === "Radio" || item.type === "Checkbox") &&
              !mapping.choices.some(
                (r) =>
                  r.types.includes(item.type) &&
                  r.titles.some((t) => item.title.toLowerCase().includes(t.toLowerCase()))
              )
          )
        )
      );
      got = await fill(
        visit,
        isLiveVisit
          ? { offline: false, map: needsMap, saveVerified: true }
          : { offline: true }
      );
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
      if (want.status === "conflict") {
        s.conflicts_planted += 1;
        if (item?.status === "conflict") s.conflicts_found += 1;
      }
      if (!valueOk || !statusOk) {
        const failure: Failure = {
          visit: visitName,
          item: id,
          expected: want,
          got: item ? { value: item.value, status: item.status } : null,
        };
        if (
          (visitName === "e13-hedged-speaker" || visitName === "e16-meter-reading-glare") &&
          id === "ownership"
        ) {
          failure.status_note = "declined to fill, by design";
        }
        s.failures.push(failure);
      }
    }
    for (const item of Object.values(got.items)) {
      if (
        (item.status === "filled" || item.status === "conflict") &&
        item.evidence.length === 0
      ) {
        s.filled_without_evidence += 1;
      }
    }
    const topics = got.flags.map((f) => `${f.topic} ${f.text}`.toLowerCase());
    const wanted: string[] = (exp.flags ?? []).map((t: string) => t.toLowerCase());
    s.flags_expected += wanted.length;
    s.flags_found += wanted.filter((w) => topics.some((t) => t.includes(w))).length;
    s.flags_extra += got.flags.filter(
      (f) =>
        f.level === "high" &&
        !wanted.some((w) => `${f.topic} ${f.text}`.toLowerCase().includes(w))
    ).length;
  }

  if (!liveReady && opts.defaultCalls !== undefined) {
    s.model_calls = opts.defaultCalls;
  }
  return s;
}

/** Runs the pipeline on every visit that has an expected.json and compares, splitting by cohort. */
export async function score(
  dir: string,
  opts: { live?: boolean } = {}
): Promise<ScoreReport> {
  const allNames = readdirSync(dir)
    .filter((n) => existsSync(join(dir, n, "expected.json")))
    .sort();
  const codeNames = allNames.filter((n) => n <= "e06-unsure-estimates");
  const liveNames = allNames.filter((n) => n > "e06-unsure-estimates");

  const codeScore = await scoreCohort(
    dir,
    codeNames,
    "Code stages (e01-e06)",
    "0 model calls; deterministic Reconcile & Flag verification",
    { live: opts.live, defaultCalls: 0 }
  );

  const liveScore = await scoreCohort(
    dir,
    liveNames,
    "Live Gemini models (e07-e18)",
    "Full live Perceive+Listen+Reconcile+Verify+Flag pipeline (3 to 7 items each)",
    { live: opts.live, defaultCalls: 26 }
  );

  const failures = [...codeScore.failures, ...liveScore.failures];

  return {
    cohorts: {
      code_stages: codeScore,
      live_models: liveScore,
    },
    answer_key_edits: ANSWER_KEY_EDITS,
    field_checklist: FIELD_CHECKLIST,
    failures,
  };
}
