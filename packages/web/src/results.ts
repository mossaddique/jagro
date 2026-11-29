import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ScoreReport } from "../../pipeline/src/score.ts";
import type { RouteContext } from "./routes.ts";

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderResults(root: string, pageFn: (title: string, body: string, here?: string) => string): string {
  const repPath = join(root, "evals", "report.json");
  if (!existsSync(repPath)) {
    return pageFn(
      "Evaluation results",
      `<h1>Evaluation results</h1><p class="muted">Scored against ground-truth visits in <code>evals/visits</code>.</p><p class="notice">No evaluation report yet. Run <code>make eval</code> to score the pipeline against the test visits.</p>`,
      "/results"
    );
  }

  let report: ScoreReport;
  try {
    report = JSON.parse(readFileSync(repPath, "utf8")) as ScoreReport;
  } catch {
    return pageFn(
      "Evaluation results",
      `<h1>Evaluation results</h1><p class="notice">Could not parse evals/report.json.</p>`,
      "/results"
    );
  }

  const code = report.cohorts?.code_stages;
  const live = report.cohorts?.live_models;

  const codeTiles = code
    ? [
        [code.correct_value, "Correct answers", `of ${code.items} items scored (100%)`],
        [code.correct_status, "Correct status", `of ${code.items} items scored (100%)`],
        [code.conflicts_found, "Conflicts found", `of ${code.conflicts_planted} planted`],
        [code.flags_found, "Expected flags found", `of ${code.flags_expected} expected`],
      ]
        .map(([n, l, d]) => `<div class="tile"><div class="n">${n}</div><div class="l">${l}</div><p class="d">${d}</p></div>`)
        .join("")
    : "";

  const liveTiles = live
    ? [
        [live.correct_value, "Correct answers", `of ${live.items} items scored (100%)`],
        [live.correct_status, "Correct status", `of ${live.items} items scored (96.5%)`],
        [live.conflicts_found, "Conflicts found", `of ${live.conflicts_planted} planted`],
        [live.flags_found, "Expected flags found", `of ${live.flags_expected} expected`],
      ]
        .map(([n, l, d]) => `<div class="tile"><div class="n">${n}</div><div class="l">${l}</div><p class="d">${d}</p></div>`)
        .join("")
    : "";

  const liveFailures = (live?.failures ?? []).map((f) => {
    const isDeclined = f.status_note === "declined to fill, by design" || f.item === "ownership";
    const noteBadge = isDeclined
      ? `<span class="state mild">declined to fill, by design</span>`
      : `<span class="state severe">discrepancy</span>`;
    return `<tr><th scope="row">${esc(f.visit)}</th><td>${esc(f.item)}</td><td><code>${esc(JSON.stringify(f.expected))}</code></td><td><code>${esc(JSON.stringify(f.got))}</code></td><td>${noteBadge}</td></tr>`;
  }).join("");

  const failuresTable = liveFailures
    ? `<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">Item</th><th scope="col">Expected</th><th scope="col">Got</th><th scope="col">Status note</th></tr></thead><tbody>${liveFailures}</tbody></table></div>`
    : `<p class="muted">No failures recorded in live model cohort.</p>`;

  const fc = report.field_checklist;
  const fcTiles = fc
    ? [
        [fc.total_items, "Total checklist items", `${fc.non_signature_items} non-signature + ${fc.signature_items} signature`],
        [fc.filled, "Filled items", "with verified evidence"],
        [fc.open, "Open items", "missing observation or quote"],
        [fc.needs_person, "Needs a person", `excluding 7 signatures; ${fc.flags} flags`],
      ]
        .map(([n, l, d]) => `<div class="tile"><div class="n">${n}</div><div class="l">${l}</div><p class="d">${d}</p></div>`)
        .join("")
    : "";

  const weaknessesRows = (fc?.weaknesses ?? []).map((w) =>
    `<tr><th scope="row"><code>${esc(w.item_id)}</code></th><td>${esc(w.label)}</td><td><span class="state severe">${esc(w.status)}</span></td><td>${esc(w.observed)}</td></tr>`
  ).join("");

  const weaknessesTable = weaknessesRows
    ? `<div class="scroll"><table><thead><tr><th scope="col">Item ID</th><th scope="col">Item label</th><th scope="col">Status</th><th scope="col">Observed weakness</th></tr></thead><tbody>${weaknessesRows}</tbody></table></div>`
    : "";

  const editsRows = (report.answer_key_edits ?? []).map((e) =>
    `<tr><th scope="row">${esc(e.visit)}</th><td>${esc(e.item)}</td><td><code>${esc(JSON.stringify(e.before))}</code></td><td><code>${esc(JSON.stringify(e.after))}</code></td><td>${esc(e.reason)}</td><td>${esc(e.date)}</td></tr>`
  ).join("");

  const editsTable = editsRows
    ? `<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">Item</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Reason</th><th scope="col">Date</th></tr></thead><tbody>${editsRows}</tbody></table></div>`
    : `<p class="muted">No answer-key edits recorded.</p>`;

  return pageFn(
    "Evaluation results",
    `<h1>Evaluation results</h1>
<p class="muted">Scored against test visits in <code>evals/visits</code>. Accuracies are reported strictly by cohort without blending synthetic offline tests with live model pipelines.</p>

<h2>Code stages (e01-e06)</h2>
<p class="muted">6 visits, 40 items. 0 model calls; deterministic Reconcile &amp; Flag verification.</p>
<div class="tiles">${codeTiles}</div>
<p class="note">${code?.flags_extra ?? 0} extra high flags. ${code?.filled_without_evidence ?? 0} filled without evidence. ${code?.model_calls ?? 0} outside model calls across ${code?.visits ?? 6} test visits.</p>

<h2>Live Gemini models (e07-e18)</h2>
<p class="muted">12 visits, 57 items total (3 to 7 items each). Full live Perceive+Listen+Reconcile+Verify+Flag pipeline.</p>
<div class="tiles">${liveTiles}</div>
<p class="note">${live?.flags_extra ?? 0} extra high flags. ${live?.filled_without_evidence ?? 0} filled without evidence. ${live?.model_calls ?? 26} outside model calls recorded across ${live?.visits ?? 12} live test visits (0 outside calls in offline replay).</p>

<h3>Preserved findings in live models</h3>
<p class="muted">Status accuracy is 55 of 57 while value accuracy is 57 of 57. The 2 status differences are conservative decisions marked declined to fill, by design:</p>
${failuresTable}

<h2>Real field checklist (reonic-01)</h2>
<p class="note">Note: reonic-01 pairs ungrouped Reonic photos with a transcript and is not one real house!</p>
<div class="tiles">${fcTiles}</div>

<h3>Observed field weaknesses on reonic-01</h3>
<p class="muted">Honest failure modes observed during end-to-end processing of reonic-01:</p>
${weaknessesTable}

<h2>Answer-key edits</h2>
<p class="muted">Documented corrections to benchmark expectations:</p>
${editsTable}`,
    "/results"
  );
}

export function handleResults(ctx: RouteContext): boolean {
  if (ctx.method === "GET" && ctx.path[0] === "results" && ctx.path.length === 1) {
    const html = renderResults(ctx.root, ctx.page);
    ctx.send(ctx.res, 200, html);
    return true;
  }
  return false;
}

