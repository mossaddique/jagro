/**
 * Renders a filled checklist as one self-contained HTML page: every answer with its
 * status as a word and its evidence beside it, the items that need a person first, and
 * the flags. No script, no outside request.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Evidence, Filled, FilledItem } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const STATUS: Record<string, { word: string; cls: string }> = {
  filled: { word: "Filled", cls: "ok" },
  conflict: { word: "Conflict", cls: "mild" },
  "needs human": { word: "Needs a person", cls: "mild" },
  missing: { word: "Missing", cls: "severe" },
};

function evidenceHtml(e: Evidence, visitDir: string, outDir: string): string {
  if (e.type === "photo") {
    const file = join(visitDir, "photos", e.ref);
    const img = existsSync(file) ? `<img src="${esc(relative(outDir, file))}" alt="${esc(e.ref)}" loading="lazy">` : "";
    return `<li class="ev photo">${img}<span>Photo ${esc(e.ref)}</span></li>`;
  }
  if (e.type === "transcript") {
    const t = Math.floor(e.timeSeconds);
    const stamp = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
    return `<li class="ev"><span>Said at ${stamp}: "${esc(e.quote)}"</span></li>`;
  }
  if (e.type === "human") return `<li class="ev"><span>Set by a person</span></li>`;
  return `<li class="ev"><span>${esc(e.ref)}</span></li>`;
}

function valueHtml(item: FilledItem): string {
  if (item.value === null || (Array.isArray(item.value) && item.value.length === 0)) return `<span class="none">No answer</span>`;
  return esc(Array.isArray(item.value) ? item.value.join(", ") : item.value);
}

function row(id: string, item: FilledItem, visitDir: string, outDir: string): string {
  const s = STATUS[item.status];
  const ev = item.evidence.length ? `<ul>${item.evidence.map((e) => evidenceHtml(e, visitDir, outDir)).join("")}</ul>` : `<span class="none">No evidence</span>`;
  const reason = item.reason ? `<p class="reason">${esc(item.reason)}</p>` : "";
  return `<tr id="${esc(id)}"><th scope="row">${esc(item.title)}</th><td>${valueHtml(item)}${reason}</td><td><span class="state ${s.cls}">${s.word}</span></td><td>${ev}</td></tr>`;
}

/** Builds the page. `outDir` is where the file will be written, so photo links resolve. */
export function report(filled: Filled, outDir: string): string {
  const tokens = readFileSync(join(ROOT, "design", "tokens.css"), "utf8");
  const visitDir = isAbsolute(filled.visit) ? filled.visit : join(ROOT, filled.visit);
  const all = filled.order.map((id) => [id, filled.items[id]] as const);
  const answers = all.filter(([, i]) => i.type !== "Signature");
  const sigs = all.length - answers.length;
  const open = answers.filter(([, i]) => i.status !== "filled" && !(i.type === "Freetext" && i.status === "missing"));
  const count = (st: string) => answers.filter(([, i]) => i.status === st).length;
  const table = (rows: readonly (readonly [string, FilledItem])[]) =>
    `<div class="scroll"><table><thead><tr><th scope="col">Item</th><th scope="col">Answer</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead><tbody>${rows.map(([id, i]) => row(id, i, visitDir, outDir)).join("")}</tbody></table></div>`;
  const flags = filled.flags.map((f) => {
    const cls = f.level === "high" ? "severe" : f.level === "medium" ? "mild" : "ok";
    const word = f.level === "high" ? "High" : f.level === "medium" ? "Medium" : "Low";
    return `<li><span class="state ${cls}">${word}</span><div><p>${esc(f.text)}</p><ul>${f.evidence.map((e) => evidenceHtml(e, visitDir, outDir)).join("")}</ul>${f.source ? `<p class="reason">Rule source: ${esc(f.source)}</p>` : ""}</div></li>`;
  }).join("");
  const stages = Object.entries(filled.stages).map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${esc(v)}</li>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Site visit: ${esc(filled.checklist)}</title>
<style>
${tokens}
*{box-sizing:border-box}
body{margin:0;font-family:var(--font);font-size:var(--size-body);line-height:var(--leading-body);color:var(--ink);background:var(--paper)}
::selection{background:var(--brand-tint)}
:focus-visible{outline:3px solid var(--brand);outline-offset:2px}
main{max-width:72rem;margin:0 auto;padding:var(--space-3)}
h1{font-size:var(--size-h2);line-height:1.15;letter-spacing:-0.02em;margin:0 0 var(--space-1)}
h2{font-size:1.375rem;letter-spacing:-0.01em;margin:var(--space-4) 0 var(--space-2)}
p{margin:0 0 var(--space-1);max-width:var(--measure)}
.summary{color:var(--muted)}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:var(--size-small);font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;padding:.75rem var(--space-2) .75rem 0;border-bottom:1px solid var(--line)}
thead th{color:var(--muted);font-weight:600}
tbody th{font-weight:600;min-width:11rem}
.state{display:inline-block;padding:.1rem .6rem;border-radius:999px;border:1px solid;font-weight:600;white-space:nowrap}
.ok{color:var(--brand);background:var(--brand-tint);border-color:var(--brand)}
.mild{color:var(--signal);background:var(--signal-tint);border-color:var(--signal)}
.severe{color:var(--danger);background:var(--danger-tint);border-color:var(--danger)}
ul{list-style:none;margin:0;padding:0}
.ev{display:flex;gap:var(--space-1);align-items:center;margin-bottom:.35rem}
.ev span{overflow-wrap:anywhere;min-width:0}
.ev img{width:72px;height:54px;object-fit:cover;border-radius:var(--radius-control);border:1px solid var(--line-strong)}
.none,.reason{color:var(--muted)}
.reason{font-size:var(--size-small);margin-top:.25rem}
.flags>li{display:flex;gap:var(--space-2);align-items:flex-start;padding:var(--space-2) 0;border-bottom:1px solid var(--line)}
.panel{background:var(--surface);border-radius:var(--radius-panel);padding:var(--space-3)}
footer{color:var(--muted);font-size:var(--size-small);margin-top:var(--space-4)}
</style></head><body><main>
<h1>${esc(filled.checklist)}</h1>
<p class="summary">${count("filled")} filled, ${count("conflict")} in conflict, ${count("needs human")} need a person, ${count("missing")} missing${sigs ? `, ${sigs} ${sigs === 1 ? "signature" : "signatures"}` : ""}. ${filled.flags.filter((f) => f.level === "high").length} high-level flags.</p>
<h2>Flags for the planner</h2>
${filled.flags.length ? `<ul class="flags">${flags}</ul>` : `<p class="none">No flags.</p>`}
<h2>Needs your attention</h2>
${open.length ? table(open) : `<p class="none">Nothing is open.</p>`}
<h2>The whole checklist</h2>
${table(all)}
<h2>How this was produced</h2>
<div class="panel"><ul>${stages}</ul><p class="reason">Outside calls in this run: ${filled.usage.model_calls} model, ${filled.usage.search_calls} search. Read from cache: ${filled.usage.cache_hits}.</p></div>
<footer>Jagro flags what should be looked at. A qualified person decides.</footer>
</main></body></html>
`;
}
