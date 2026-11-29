/**
 * Evaluates the pipeline on test visits and outputs the split-cohort score report.
 * Can be imported or run directly with: node evals/score.ts
 */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  score,
  scoreCohort,
  ANSWER_KEY_EDITS,
  FIELD_CHECKLIST,
  type ScoreReport,
  type CohortScore,
  type AnswerKeyEdit,
  type FieldChecklist,
  type Weakness,
  type Failure,
  type Score,
  type LegacyScore,
} from "../packages/pipeline/src/score.ts";

export {
  score,
  scoreCohort,
  ANSWER_KEY_EDITS,
  FIELD_CHECKLIST,
  type ScoreReport,
  type CohortScore,
  type AnswerKeyEdit,
  type FieldChecklist,
  type Weakness,
  type Failure,
  type Score,
  type LegacyScore,
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

async function main(): Promise<void> {
  const visitsDir = process.argv[2] || join(ROOT, "evals", "visits");
  const outFile = process.argv[3] || join(ROOT, "evals", "report.json");
  const rep = await score(visitsDir, { live: false });
  writeFileSync(outFile, JSON.stringify(rep, null, 2) + "\n");
  console.log(`Wrote eval report to ${outFile}`);
  console.log(
    `Code stages: ${rep.cohorts.code_stages.correct_value}/${rep.cohorts.code_stages.items} value, ${rep.cohorts.code_stages.correct_status}/${rep.cohorts.code_stages.items} status`
  );
  console.log(
    `Live models: ${rep.cohorts.live_models.correct_value}/${rep.cohorts.live_models.items} value, ${rep.cohorts.live_models.correct_status}/${rep.cohorts.live_models.items} status (${rep.failures.length} declined to fill, by design)`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
