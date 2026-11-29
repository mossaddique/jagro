/**
 * The overview: what an installer's team needs to see across visits. `summarize` is plain
 * arithmetic over the saved results, so every number on the page can be traced to a visit.
 * Nothing here calls a model.
 */
import type { Filled, FilledItem } from "../../pipeline/src/types.ts";

import { drawnState, MARK, ring, WORDMARK } from "./brand.ts";

export type VisitRecord = { id: string; filled: Filled | null; date?: string };
export type VisitState = "High flag" | "Needs review" | "Ready to plan" | "Not filled";
export type VisitRow = { id: string; name: string; date: string; state: VisitState; high: number; open: number; counts: Record<"filled" | "person" | "conflict" | "missing", number>; calls: number };
export type Summary = {
  rows: VisitRow[]; filledVisits: number; ready: number; highFlag: number; waiting: number; totalItems: number;
  flags: { topic: string; visits: number; level: string }[];
  open: { title: string; open: number; asked: number }[];
  sources: { label: string; count: number }[];
  calls: number; cacheReads: number;
};

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
// A signature is always a person's job and an empty notes field is not a gap, so neither counts as open.
export const isOpen = (i: FilledItem): boolean =>
  i.status !== "filled" && i.type !== "Signature" && !(i.type === "Freetext" && i.status === "missing");
const ORDER: VisitState[] = ["High flag", "Needs review", "Ready to plan", "Not filled"];

/** True for paperwork and registration items handled at the desk rather than by inspecting the house. */
export function isOfficeOnlyItem(item: FilledItem, filled?: Filled): boolean {
  const t = (item.title || "").toLowerCase();
  if (
    t.includes("power of attorney") ||
    t.includes("vollmacht") ||
    t.includes("mandate") ||
    t.includes("photo quality check") ||
    t.includes("competing offer") ||
    t.includes("other offer") ||
    t.includes("date of birth") ||
    t.includes("financing") ||
    t.includes("payment") ||
    t.includes("tariff") ||
    t.includes("reduced grid fees") ||
    t.includes("14a enwg") ||
    t.includes("apply for a meter") ||
    t.includes("is the building listed") ||
    t.includes("heritage protection") ||
    t.includes("listed building") ||
    t.startsWith("more information about") ||
    t.startsWith("details of the existing system") ||
    t.includes("connection to the control box")
  ) {
    return true;
  }
  if (t.includes("photos of the solar thermal system") && filled) {
    const solarThermalUnconfirmed = Object.values(filled.items).some(
      (other) => (other.title || "").toLowerCase().includes("is there a solar thermal system") && other.status !== "filled",
    );
    if (solarThermalUnconfirmed) return true;
  }
  return false;
}

/** Labels repeated checklist item titles by their block (or distinct segment) so every row is unambiguous. */
export function displayItemTitle(id: string, filled: Filled): string {
  const item = filled.items[id];
  if (!item) return id;
  const dups = filled.order.filter((k) => filled.items[k]?.title === item.title);
  if (dups.length <= 1) return item.title;

  const blocks = new Set(dups.map((k) => filled.items[k]?.block?.trim()).filter(Boolean));
  const segments = new Set(dups.map((k) => filled.items[k]?.segment?.trim()).filter(Boolean));
  const label =
    blocks.size > 1
      ? item.block?.trim()
      : segments.size > 1
        ? item.segment?.trim()
        : item.block?.trim() || item.segment?.trim() || `#${dups.indexOf(id) + 1}`;
  return label ? `${item.title} (${label})` : item.title;
}

/** Turns saved results into the figures the overview shows. */
export function summarize(visits: VisitRecord[]): Summary {
  const rows: VisitRow[] = [];
  const flagVisits = new Map<string, { visits: Set<string>; level: string }>();
  const openBy = new Map<string, { open: number; asked: number }>();
  const src = { "A photo": 0, "The conversation": 0, "Both": 0, "A person's correction": 0 };
  let waiting = 0, totalItems = 0, calls = 0, cacheReads = 0;
  for (const v of visits) {
    const vDate = v.filled?.date ?? v.date ?? new Date().toISOString().slice(0, 10);
    if (!v.filled) { rows.push({ id: v.id, name: v.id, date: vDate, state: "Not filled", high: 0, open: 0, counts: { filled: 0, person: 0, conflict: 0, missing: 0 }, calls: 0 }); continue; }
    const items = v.filled.order.map((k) => v.filled!.items[k]).filter((i) => i.type !== "Signature");
    const counts = { filled: 0, person: 0, conflict: 0, missing: 0 };
    for (const i of items) {
      counts[i.status === "filled" ? "filled" : i.status === "conflict" ? "conflict" : i.status === "missing" ? "missing" : "person"] += 1;
      const o = openBy.get(i.title) ?? { open: 0, asked: 0 };
      o.asked += 1;
      if (isOpen(i)) o.open += 1;
      openBy.set(i.title, o);
      if (i.status !== "filled") continue;
      const kinds = new Set(i.evidence.map((e) => e.type));
      if (kinds.has("human")) src["A person's correction"] += 1;
      else if (kinds.has("photo") && kinds.has("transcript")) src.Both += 1;
      else if (kinds.has("photo")) src["A photo"] += 1;
      else if (kinds.has("transcript")) src["The conversation"] += 1;
    }
    const unseenHigh = v.filled.flags.filter((f, idx) =>
      f.level === "high" &&
      !(v.filled?.seenFlags?.includes(f.rule) || v.filled?.seenFlags?.includes(idx) || v.filled?.seenFlags?.includes(String(idx)))
    ).length;
    const open = items.filter(isOpen).length;
    for (const f of v.filled.flags) {
      const e = flagVisits.get(f.topic) ?? { visits: new Set<string>(), level: f.level };
      e.visits.add(v.id);
      if (f.level === "high" || (f.level === "medium" && e.level === "low")) e.level = f.level;
      flagVisits.set(f.topic, e);
    }
    waiting += open; totalItems += items.length; calls += v.filled.usage.model_calls; cacheReads += v.filled.usage.cache_hits;
    const rowName = !v.filled.checklist || v.filled.checklist === "checklist" ? v.id : v.filled.checklist;
    rows.push({ id: v.id, name: rowName, date: vDate, state: unseenHigh ? "High flag" : open ? "Needs review" : "Ready to plan", high: unseenHigh, open, counts, calls: v.filled.usage.model_calls });
  }
  rows.sort((a, b) =>
    (a.id === "reonic-01" ? -1 : b.id === "reonic-01" ? 1 : 0) ||
    ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
    b.high - a.high ||
    b.open - a.open ||
    a.id.localeCompare(b.id),
  );
  const filledRows = rows.filter((r) => r.state !== "Not filled");
  return {
    rows, filledVisits: filledRows.length, ready: filledRows.filter((r) => r.state === "Ready to plan").length, highFlag: filledRows.filter((r) => r.state === "High flag").length, waiting, totalItems,
    flags: [...flagVisits].map(([topic, e]) => ({ topic, visits: e.visits.size, level: e.level })).sort((a, b) => b.visits - a.visits || a.topic.localeCompare(b.topic)),
    open: [...openBy].map(([title, o]) => ({ title, ...o })).filter((o) => o.open > 0).sort((a, b) => b.open - a.open || a.title.localeCompare(b.title)).slice(0, 8),
    sources: Object.entries(src).map(([label, count]) => ({ label, count })),
    calls, cacheReads,
  };
}

const STATE_CLASS: Record<VisitState, string> = { "High flag": "severe", "Needs review": "mild", "Ready to plan": "ok", "Not filled": "" };
const SEGMENTS = [["filled", "m-filled", "filled", "Filled"], ["person", "m-person", "need a person", "Needs a person"], ["conflict", "m-conflict", "in conflict", "Conflict"], ["missing", "m-missing", "missing", "Missing"]] as const;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function stack(r: VisitRow): string {
  const total = SEGMENTS.reduce((n, [k]) => n + r.counts[k], 0);
  if (!total) return `<span class="muted">No result yet</span>`;
  const text = SEGMENTS.filter(([k]) => r.counts[k]).map(([k, , word]) => `${r.counts[k]} ${word}`).join(", ");
  return `<div class="stack" role="img" aria-label="${esc(text)}">${SEGMENTS.filter(([k]) => r.counts[k]).map(([k, cls, word]) => `<span class="${cls}" style="flex:${r.counts[k]}" data-tip="${r.counts[k]} of ${total} ${word}"></span>`).join("")}</div>`;
}

function barList(rows: { label: string; value: number; note: string }[], max: number): string {
  return `<div class="bars">${rows.map((r) => `<span>${esc(r.label)}</span><span class="track"><span class="bar" style="width:${Math.round((r.value / max) * 100)}%"${r.value ? "" : " hidden"} data-tip="${esc(`${r.label}: ${r.note}`)}"></span></span><span class="v">${esc(r.note)}</span>`).join("")}</div>`;
}

const TIP = `<div id="tip" hidden></div><script>
const tip = document.getElementById("tip");
document.addEventListener("pointermove", (e) => {
  const t = e.target.closest ? e.target.closest("[data-tip]") : null;
  if (!t) { tip.hidden = true; return; }
  tip.textContent = t.dataset.tip; tip.hidden = false;
  tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + "px"; tip.style.top = (e.clientY + 14) + "px";
});
</script>`;

/** Renders the consultant Home screen: value sentence, New visit button, and crisp visit cards. */
export function homeHtml(visits: VisitRecord[], mode: string, demo = false, s: Summary = summarize(visits)): string {
  const demoNote = demo ? `<p class="note">The hosted demo may take half a minute to wake.</p>` : "";
  const modeNote = mode && !/^Reading from /.test(mode) ? `<p class="note">${esc(mode)}</p>` : "";
  const sourceFoot = /^Reading from /.test(mode) || /Reading from /.test(mode)
    ? `<p class="reason">${esc(mode)}</p>`
    : "";

  const cards = s.rows.map((r) => {
    const rec = visits.find((v) => v.id === r.id);
    if (!rec?.filled) {
      return `<li class="visit-card"><div class="visit-card-top"><a class="visit-link" href="/visits/${esc(r.id)}">${esc(r.name)}</a><span class="state mild">Not filled yet</span></div><p class="visit-meta">Not filled yet</p></li>`;
    }
    const nonSig = SEGMENTS.reduce((n, [k]) => n + r.counts[k], 0);
    const filledCount = r.counts.filled;
    const totalRisks = rec.filled.flags.length;
    const badge = r.open === 0
      ? `<span class="state ok">Ready to leave</span>`
      : `<span class="state ${r.high > 0 ? "severe" : "mild"}">${r.open} still open</span>`;
    const meta = `${filledCount} of ${nonSig} filled, ${r.open} still open, ${totalRisks} ${totalRisks === 1 ? "risk" : "risks"}`;
    return `<li class="visit-card"><div class="visit-card-top"><a class="visit-link" href="/visits/${esc(r.id)}">${esc(r.name)}</a>${badge}</div><p class="visit-meta">${esc(meta)}</p></li>`;
  }).join("");

  const listHtml = s.rows.length
    ? `<h2>Visits</h2><ul class="visit-list">${cards}</ul>${sourceFoot}`
    : `${drawnState("no-visits", "No visits yet.", "Start a new visit to fill your checklist.", `<div class="row"><a class="button primary" href="/new">New visit</a><form method="post" action="/examples"><button type="submit">Load the seven made-up visits</button></form></div>`)}${sourceFoot}`;

  return `<div class="band"><div class="hero"><div><h1 class="home-lead">Jagro fills your site visit checklist from your photos and the conversation, and tells you what is still open before you leave.</h1><a class="button primary" href="/new">New visit</a></div></div></div>
${demoNote}${modeNote}${listHtml}`;
}

/** The overview page body. */
export function dashboardHtml(s: Summary, mode: string, demo = false, from = "", to = ""): string {
  if (s.rows.length === 0) {
    return drawnState("no-visits", "No visits yet.", "Start one, or load the seven made-up visits to see a full queue.", `<div class="row"><a class="button primary" href="/visits">Start a visit</a><form method="post" action="/examples"><button type="submit">Load the seven made-up visits</button></form></div>`, "h1");
  }
  const tiles = [
    [s.filledVisits, "Visits filled", `of ${s.rows.length} in this workspace`],
    [s.ready, "Ready to plan", `of ${s.filledVisits}. Nothing open, no high flag`],
    [s.highFlag, "With a high flag", `of ${s.filledVisits}. Look before an offer goes out`],
    [s.waiting, "Open answers", `of ${s.totalItems} across all visits`],
  ].map(([n, l, d]) => `<div class="tile"><div class="n">${n}</div><div class="l">${l}</div><p class="d">${d}</p></div>`).join("");
  const queue = s.rows.map((r) => `<tr><th scope="row"><a href="/visits/${esc(r.id)}">${esc(r.name)}</a></th><td>${esc(r.date)}</td><td>${r.state === "Not filled" ? `<span class="muted">Not filled</span>` : `<span class="state ${STATE_CLASS[r.state]}">${r.state}</span>`}</td><td>${r.high}</td><td>${r.state === "Not filled" ? "" : `${r.open} of ${SEGMENTS.reduce((n, [k]) => n + r.counts[k], 0)}`}</td><td>${stack(r)}</td></tr>`).join("");
  const maxFlag = Math.max(1, ...s.flags.map((f) => f.visits));
  const maxOpen = Math.max(1, ...s.open.map((o) => o.open));
  const maxSrc = Math.max(1, ...s.sources.map((x) => x.count));
  const answered = s.sources.reduce((n, x) => n + x.count, 0);
  // The band: one sentence, the one action, and the loop with its count in words.
  const filledAnswers = s.rows.reduce((n, r) => n + r.counts.filled, 0);
  const top = s.rows.find((r) => r.state !== "Not filled") ?? s.rows[0];
  const headline = s.highFlag > 1 ? `${s.highFlag} of ${s.filledVisits} visits carry a high flag. Open those first.`
    : s.highFlag === 1 ? `1 of ${s.filledVisits} visits carries a high flag. Open that one first.`
    : s.waiting > 0 ? `${s.waiting} of ${s.totalItems} answers are still open.`
    : "Nothing left open. Every visit is ready to plan.";
  const readyLine = s.waiting === 0 ? "Nothing is open." : `${s.waiting} ${s.waiting === 1 ? "is" : "are"} still open. ${s.ready ? `${s.ready} of ${s.filledVisits} visits ${s.ready === 1 ? "is" : "are"} ready to plan.` : "No visit is ready to plan yet."}`;
  const demoNote = demo ? `<p class="note">The hosted demo may take half a minute to wake.</p>` : "";
  const filterForm = `<form method="get" action="/" class="filter-bar"><div class="field"><label for="from">From</label><input type="date" id="from" name="from" value="${esc(from)}"></div><div class="field"><label for="to">To</label><input type="date" id="to" name="to" value="${esc(to)}"></div><button type="submit">Filter</button>${from || to ? `<a class="button" href="/">Clear</a>` : ""}</form>`;
  return `<div class="band"><div class="hero"><div><h1>${headline}</h1><a class="button primary" href="/visits/${esc(top.id)}">Open ${esc(top.name)}</a></div>
<div class="loop">${ring(filledAnswers, s.totalItems, true)}<div><strong>${filledAnswers} of ${s.totalItems} answers filled</strong><span>${readyLine}</span></div></div></div></div>
${demoNote}<p class="note">${esc(mode)} Every figure is counted from the visits in this workspace.</p>
<div class="tiles">${tiles}</div>
<h2>Work queue</h2><p class="muted">Most serious first. A visit is ready to plan when nothing is open and no high flag is set.</p>
${filterForm}
<ul class="legend">${SEGMENTS.map(([, cls, , label]) => `<li><i class="${cls}"></i>${label}</li>`).join("")}</ul>
<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">Date</th><th scope="col">State</th><th scope="col">High flags</th><th scope="col">Open answers</th><th scope="col">Answers by status</th></tr></thead><tbody>${queue}</tbody></table></div>
<div class="cols">
<section><h2>What gets flagged</h2><p class="muted">Visits in which each risk was flagged. Price these into offers before the second visit finds them.</p>
${s.flags.length ? barList(s.flags.map((f) => ({ label: sentence(f.topic), value: f.visits, note: `${f.visits} of ${s.filledVisits}` })), maxFlag) : `<p class="muted">No flags yet.</p>`}</section>
<section><h2>What is left open most</h2><p class="muted">Questions and photos that most often come back unanswered. Brief the field team on the top three.</p>
${s.open.length ? barList(s.open.map((o) => ({ label: o.title, value: o.open, note: `${o.open} of ${o.asked}` })), maxOpen) : `<p class="muted">Nothing left open.</p>`}</section>
<section><h2>Where filled answers come from</h2><p class="muted">${answered} filled answers. Each one cites its source on the visit page.</p>
${barList(s.sources.map((x) => ({ label: x.label, value: x.count, note: String(x.count) })), maxSrc)}</section>
<section><h2>Running cost</h2><p class="muted">Model calls made by the last run of each visit. Opening, correcting and this page cost none.</p>
<div class="tiles" style="grid-template-columns:repeat(2,minmax(0,1fr));margin-top:var(--space-2)"><div class="tile"><div class="n">${s.calls}</div><div class="l">Model calls</div></div><div class="tile"><div class="n">${s.cacheReads}</div><div class="l">Results read from disk</div></div></div></section>
</div>${TIP}`;
}

/** Calculates the seriousness ranking for open checklist items (1 = most urgent, 4 = lowest urgency). */
export function itemSeriousnessRank(item: FilledItem, flags: { level: string; topic: string; text: string; rule: string }[] = []): number {
  const t = (item.title || "").toLowerCase();
  const r = (item.reason || "").toLowerCase();

  // Tier 1: High-severity flags / safety & unreadable photo issues (asbestos, meter cabinet hazard, blur/unusable/unreadable photo)
  const isSafetyOrUnusable =
    r.includes("blur") ||
    r.includes("unusable") ||
    r.includes("not usable") ||
    r.includes("no meter number") ||
    r.includes("could be read") ||
    t.includes("asbestos") ||
    r.includes("asbestos") ||
    t.includes("hazard") ||
    flags.some((f) => {
      if (f.level !== "high") return false;
      const fTopic = (f.topic || "").toLowerCase();
      if (fTopic.includes("meter")) {
        return t.includes("meter cabinet") || (item.type === "Image" && t.includes("meter"));
      }
      if (fTopic.includes("asbestos") && (t.includes("asbestos") || r.includes("asbestos"))) return true;
      if (fTopic && t.includes(fTopic)) return true;
      return false;
    });
  if (isSafetyOrUnusable) return 1;

  // Tier 2: Conflicts (e.g. Roof pitch: the sources disagree)
  if (item.status === "conflict" || r.includes("disagree") || r.includes("sources disagree")) return 2;

  // Tier 3: Missing or unfilled photo slots
  if (item.type === "Image") return 3;

  // Tier 4: Not sure & Ask questions
  return 4;
}

/** The consultant's list for one visit: what to capture before driving away. Empty when nothing is open. */
export function beforeYouLeave(filled: Filled): string {
  const answers = filled.order.map((id) => filled.items[id]).filter((i) => i.type !== "Signature");
  const done = answers.filter((i) => i.status === "filled").length;
  const unseenHigh = filled.flags.filter(
    (f, idx) =>
      f.level === "high" &&
      !(filled.seenFlags?.includes(f.rule) || filled.seenFlags?.includes(idx) || filled.seenFlags?.includes(String(idx))),
  ).length;

  const openEntries: { id: string; item: FilledItem; rank: number }[] = [];
  for (const id of filled.order) {
    const i = filled.items[id];
    if (!isOpen(i)) continue;
    openEntries.push({ id, item: i, rank: itemSeriousnessRank(i, filled.flags) });
  }

  // Sort strictly by seriousness tier (1 to 4), with Not sure before Ask in Tier 4
  openEntries.sort((a, b) => a.rank - b.rank || ((a.item.status === "needs human" ? 0 : 1) - (b.item.status === "needs human" ? 0 : 1)));

  if (!openEntries.length && unseenHigh === 0) {
    return drawnState("nothing-open", "Nothing left open. You can leave.", "Every answer is filled. The planner takes it from here.");
  }
  if (!openEntries.length) {
    return drawnState("nothing-open", "Nothing left open. You can leave.", "Every answer is filled. The planner takes it from here.");
  }

  const formatTodo = ({ id, item: i }: { id: string; item: FilledItem }) => {
    const label = displayItemTitle(id, filled);
    const link = `<a href="#${encodeURIComponent(id)}">${esc(label)}</a>`;
    if (i.type === "Image") return `<li><span class="state severe">Photo</span><span>Take ${link}${i.reason ? `. ${esc(i.reason)}` : ""}</span></li>`;
    if (i.status === "missing") return `<li><span class="state mild">Ask</span><span>${link}</span></li>`;
    return `<li><span class="state mild">Check</span><span>${link}${i.status === "conflict" ? ": the sources disagree" : ": Jagro is not sure. Check it yourself"}</span></li>`;
  };

  const siteEntries = openEntries.filter((e) => !isOfficeOnlyItem(e.item, filled));
  const officeEntries = openEntries.filter((e) => isOfficeOnlyItem(e.item, filled));
  const siteTodo = siteEntries.map(formatTodo);
  const officeTodo = officeEntries.map(formatTodo);

  const siteSection = siteTodo.length
    ? `<p>${done} of ${answers.length} answers are filled. Get these while you are still in the house. Each one links to its answer below.</p><ul class="todo panel">${siteTodo.join("")}</ul>`
    : `<p>${done} of ${answers.length} answers are filled. Nothing left to capture on the house.</p>`;

  const officeSection = officeTodo.length
    ? `<h3 style="margin:var(--space-2) 0 var(--space-1);font-size:1.125rem">For the office</h3><p style="margin:0 0 var(--space-1)">Paperwork and registration items that do not need a return trip.</p><ul class="todo panel">${officeTodo.join("")}</ul>`
    : "";

  return `<div class="band"><div class="loop">${ring(done, answers.length)}<div><p class="muted" style="margin:0 0 .25rem;font-weight:700">Before you leave the site</p><h2>Not yet. ${openEntries.length} ${openEntries.length === 1 ? "thing is" : "things are"} still open.</h2></div></div>
${siteSection}${officeSection}</div>`;
}

/** The living design system page. It is rendered with the same tokens and component styles as the product. */
export function designHtml(tokens: string): string {
  const colours = [...tokens.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});(?:[ \t]*\/\*[ \t]*(.*?)[ \t]*\*\/)?/gi)].map((m) => `<div class="swatch"><i style="background:var(--${m[1]})"></i><div><code>--${m[1]}</code><br>${m[2]}${m[3] ? `<br><span class="muted">${esc(m[3])}</span>` : ""}</div></div>`).join("");
  const spec = (name: string, rule: string, demo: string) => `<div class="spec"><p><strong>${name}</strong><br>${rule}</p><div>${demo}</div></div>`;
  const row: VisitRow = { id: "x", name: "x", state: "Needs review", high: 0, open: 4, counts: { filled: 10, person: 2, conflict: 2, missing: 2 }, calls: 0 };
  return `<h1>Design system</h1><p>This page is drawn with the product's own tokens and component styles (<code>design/tokens.css</code>, <code>design/components.css</code>). If it looks wrong here, it is wrong in the product. The rules are in <code>design/DESIGN.md</code>.</p>
<h2>Brand</h2>
${spec("Wordmark", "Black on white or on yellow. The ring is the o. Never redrawn, stretched or recoloured.", `<div style="font-size:4.5rem">${WORDMARK}</div>`)}
${spec("Mark", "The ring alone, for the favicon, the app icon and small spaces.", `<div style="font-size:3rem">${MARK}</div>`)}
${spec("The loop", "The same ring shows how much is filled. It always sits next to the count in words. Never on a risk flag.", `<div class="loop">${ring(10, 15)}<div><strong>10 of 15 answers filled</strong><span>5 are still open.</span></div></div>`)}
${spec("The band", "The one yellow block on a page. It holds the one thing that matters and the one action.", `<div class="band" style="box-shadow:none;clip-path:none;border-radius:var(--radius-panel);padding:var(--space-3);margin:0"><h2>Not yet. 5 things are still open.</h2><button class="primary" type="button">Fill checklist</button></div>`)}
<h2>Colour</h2><p class="muted">Light theme only. Every colour is a token. Text pairs are at least 4.5:1; chart marks at least 3:1. Yellow is a fill, never text and never a status.</p><div class="swatches">${colours}</div>
<h2>Type</h2>
${spec("Page title", "h1. One per page. Weight 800, tight leading.", `<h1 style="margin:0">Site visit, 14 Birch Lane</h1>`)}
${spec("Section heading", "h2. Sentence case, no label above it.", `<h2 style="margin:0">Needs your attention</h2>`)}
${spec("Body", "Under 75 characters a line.", `<p>The roof looks like corrugated fibre cement, which may contain asbestos.</p><p class="muted">Secondary text uses the muted ink.</p>`)}
${spec("Figures", "Tabular figures for counts, times and sizes.", `<span class="tile" style="display:inline-block"><span class="n">12</span></span>`)}
<h2>Components</h2>
${spec("Buttons", "One primary action per page, named by its result. 44px tall at least.", `<div class="row"><button class="primary" type="button">Fill checklist</button><button type="button">Save answer</button><button type="button" disabled>Fill checklist</button></div><p class="reason">A disabled button sits next to a sentence saying why.</p>`)}
${spec("Status", "Always a word. The tint supports the word; colour is never the only signal.", `<div class="row"><span class="state ok">Filled</span><span class="state mild">Needs a person</span><span class="state mild">Conflict</span><span class="state severe">Missing</span><span class="state seen">Seen</span></div>`)}
${spec("Flag level", "High, Medium, Low, with the reason and the evidence beside it.", `<ul class="flags"><li><span class="state severe">High</span><div><p>The meter cabinet looks outdated.</p><ul><li class="ev"><span>Photo meter_01.jpg</span></li></ul><p class="reason">Rule source: Reonic track brief, domain tips</p></div></li></ul>`)}
${spec("Evidence", "Beside the answer, in the same row: the photo or the exact words.", `<ul><li class="ev"><span>Said at 1:04: "Clay tiles, the normal ones"</span></li><li class="ev"><span>Set by a person</span></li></ul>`)}
${spec("Form fields", "Label above, 16px text, 44px tall.", `<div class="field"><label for="ds-name">Visit name</label><input type="text" id="ds-name" value="Birch Lane 14"></div><form class="fix" onsubmit="return false"><select aria-label="Example answer"><option>Pantile</option><option>Other</option></select><button type="button">Save answer</button></form>`)}
${spec("Filter bar", "Date range filter for queues and lists.", `<form class="filter-bar" onsubmit="return false"><div class="field"><label for="ds-from">From</label><input type="date" id="ds-from" value="2026-11-01"></div><div class="field"><label for="ds-to">To</label><input type="date" id="ds-to" value="2026-11-30"></div><button type="button">Filter</button></form>`)}
${spec("Slot card", "One upload slot on the photo slots view, showing its photos and the move control.", `<div class="slot-card" style="max-width:20rem"><div class="row" style="justify-content:space-between;align-items:center"><h3 style="margin:0">Meter cabinet</h3><span class="state ok">Filled</span></div><p class="muted" style="margin:0">Overview of the meter installation</p></div>`)}
${spec("Guided capture", "Step-by-step phone photo check with plain retake reasons and escape hatches.", `<div class="capture-step is-current" style="max-width:24rem"><div class="capture-step-head"><div><span class="muted" style="font-size:var(--size-small)">Photo 1 of 4</span><h3>Photos of the meter cabinet: Open meter cabinet</h3></div><span class="state mild">Current</span></div></div>`)}
${spec("Notice", "What happened, that nothing was lost, what to do.", `<p class="notice">That file is larger than 10 MB. Nothing was saved.</p>`)}
${spec("Panel", "A quiet surface for one group of controls. Never nested.", `<div class="panel" style="margin:0"><p style="margin:0">Add photos, add the transcript, fill the checklist.</p></div>`)}
${spec("To-do list", "The consultant's list before leaving the site.", `<ul class="todo panel" style="margin:0"><li><span class="state severe">Photo</span><span>Take House connection box and main fuse</span></li><li><span class="state mild">Ask</span><span>Can scaffolding be put up?</span></li></ul>`)}
<h2>Data display</h2>
${spec("Stat tile", "A count with a plain label and what it is out of. No trend arrows, no invented comparisons.", `<div class="tile" style="max-width:16rem"><div class="n">3</div><div class="l">Ready to plan</div><p class="d">Every answer filled, no high flag</p></div>`)}
${spec("Status bar", "One bar per visit. 2px gaps, fixed order, a legend above, the counts in the table beside it and on hover.", `<ul class="legend">${SEGMENTS.map(([, cls, , label]) => `<li><i class="${cls}"></i>${label}</li>`).join("")}</ul><div style="max-width:20rem">${stack(row)}</div>`)}
${spec("Bar list", "One series, one colour, the value written at the end of every row. For counts by category.", barList([{ label: "Asbestos", value: 3, note: "3 of 7" }, { label: "Meter cabinet", value: 2, note: "2 of 7" }], 3))}
${spec("Table", "For anything compared across rows. Scrolls sideways inside its own box on a phone.", `<div class="scroll"><table><thead><tr><th scope="col">Item</th><th scope="col">Answer</th><th scope="col">Status</th></tr></thead><tbody><tr><th scope="row">Tile type</th><td>Other</td><td><span class="state mild">Conflict</span></td></tr></tbody></table></div>`)}
<h2>States with a drawing</h2><p class="muted">One drawing, one sentence, one action. These six are the whole set. None of them appears on or next to a risk flag.</p>
${drawnState("no-visits", "No visits yet.", "Start one, or load the seven made-up visits to see a full queue.")}
${drawnState("nothing-open", "Nothing left open. You can leave.", "Every answer is filled. The planner takes it from here.")}
${drawnState("blurred-photo", "That photo came out blurred.", "It was not used as evidence. Take it again while you are still on site.")}
${drawnState("conflict", "The photo and the owner disagree.", "Look at both sources, then save the answer you trust.")}
${drawnState("models-off", "Showing saved results.", "Live checks run on the connected server. Saved results still open.")}
${drawnState("not-found", "Nothing at this address.", "The visit may have been renamed.")}
${TIP}`;
}
