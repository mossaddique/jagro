#!/usr/bin/env node
/**
 * The local workspace: a small web server with no dependencies. It lists visits, takes a
 * checklist, photos and a transcript, runs the pipeline, shows every answer beside its
 * evidence, and takes corrections. It listens on this machine only.
 *
 *   node packages/web/src/server.ts [--port 4173] [--offline] [--demo]
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { partLabel } from "../../pipeline/src/checklist.ts";
import { fill, loadConfig } from "../../pipeline/src/fill.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import type { Score } from "../../pipeline/src/score.ts";
import { readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Checklist, Evidence, Filled, FilledItem, Flag, Item } from "../../pipeline/src/types.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import { logLedgerEvent, learnMapping } from "../../pipeline/src/ledger.ts";
import {
  beforeYouLeaveSpeech,
  checkVerify,
  clickhouseStatus,
  deleteVisitFromClickHouse,
  endpointFor,
  ensureClickHouseTables,
  findCachedSpeech,
  getSessionSecret,
  gradiumStatus,
  loadVisitsFromClickHouse,
  saveVisitToClickHouse,
  signSession,
  startVerify,
  synthesizeSpeech,
  verifySession,
  vonageStatus,
  vonageSmsStatus,
} from "../../providers/src/index.ts";
import { drawnState, WORDMARK } from "./brand.ts";
import { applyBrowserState, buildBrowserStateCookie, findVisitDir, isBrowserState, listAvailableVisitDirs, readBrowserStateMap, resolveBaseFilled } from "./browser-state.ts";
import { beforeYouLeave, dashboardHtml, designHtml, displayItemTitle, isOpen, summarize, type VisitRecord } from "./dashboard.ts";
import { renderQrSvg } from "./qr.ts";
import { PUBLIC_ROUTES, runRoutes, WORKSPACE_ROUTES, type RouteContext } from "./routes.ts";
import { getUpstreamUrl, tryProxyToUpstream } from "./upstream-proxy.ts";
import "./upload-links.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DATA_DIR = process.env.JAGRO_DATA_DIR || join(ROOT, "data");
const VISITS = join(DATA_DIR, "visits");
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD = 12 * 1024 * 1024;
const MAX_HARD_ABORT = 32 * 1024 * 1024;
const MAX_PHOTOS_PER_VISIT = 15;
const activeFills = new Map<string, Promise<void>>();
const lastFillNotice = new Map<string, string>();
const argv = process.argv.slice(2);
const PORT = Number(argv[argv.indexOf("--port") + 1]) || Number(process.env.PORT) || 4173;
const OFFLINE = argv.includes("--offline");
const isOffline = () => OFFLINE || process.env.JAGRO_OFFLINE === "1";
const isDemo = () => argv.includes("--demo") || process.env.JAGRO_DEMO === "1";
const isHostedDemo = () => process.env.JAGRO_HOSTED_DEMO === "1" || process.env.VERCEL === "1";
const isPublicLive = () => process.env.JAGRO_PUBLIC_LIVE === "1";
// Local by default. Set HOST=0.0.0.0 only inside a container or behind your own access control: there is no sign-in.
const HOST = process.env.HOST || "127.0.0.1";
const isHosted = () => (HOST !== "127.0.0.1" && HOST !== "localhost") || process.env.JAGRO_HOSTED === "1";
// Type version B: set JAGRO_TYPE=outfit to use the self-hosted Outfit typeface. Unset, the workspace uses device fonts.
const OUTFIT = process.env.JAGRO_TYPE === "outfit" && existsSync(join(ROOT, "design", "fonts", "outfit-variable.woff2"));
const IMAGE = /\.(jpe?g|png|webp|heic)$/i;
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };

// The favicon is the mark. It is small and fixed, so it lives here and needs no file on disk.
const MARK_FILE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><title>Jagro</title><circle fill="none" stroke="#141414" cx="32.00" cy="32.00" r="22.00" stroke-width="18.00"/><circle fill="none" stroke="#ffd60a" stroke-linecap="round" cx="32.00" cy="32.00" r="22.00" stroke-width="11" stroke-dasharray="24.88 138.23" transform="rotate(-78 32.00 32.00)"/></svg>`;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
const safeName = (s: string) => basename(s).replace(/[^A-Za-z0-9._-]/g, "_");
const rel = (dir: string) => relative(ROOT, dir);
const STATUS: Record<string, { word: string; cls: string }> = {
  filled: { word: "Filled", cls: "ok" }, conflict: { word: "Conflict", cls: "mild" },
  "needs human": { word: "Needs a person", cls: "mild" }, missing: { word: "Missing", cls: "severe" },
};

type DemoVisit = { id: string; dir: string; checklist: Checklist; filled: Filled; date: string };
let demoCache: Map<string, DemoVisit> | null = null;

async function getDemoVisits(): Promise<Map<string, DemoVisit>> {
  if (demoCache) return demoCache;
  const cache = new Map<string, DemoVisit>();
  const sources: [string, string][] = [["example", join(ROOT, "fixtures", "visits", "v01")]];
  const evals = join(ROOT, "evals", "visits");
  if (existsSync(evals)) {
    for (const name of readdirSync(evals).sort()) {
      sources.push([slug(name), join(evals, name)]);
    }
  }
  for (const [name, from] of sources) {
    if (!existsSync(join(from, "checklist.json"))) continue;
    const checklist = JSON.parse(readFileSync(join(from, "checklist.json"), "utf8")) as Checklist;
    let filled: Filled;
    const fPath = join(from, "filled.json");
    if (existsSync(fPath)) {
      filled = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    } else {
      filled = await fill(from, { offline: true });
    }
    let date = filled.date;
    if (!date) {
      try { date = statSync(join(from, "checklist.json")).mtime.toISOString().slice(0, 10); } catch {}
    }
    date = date ?? new Date().toISOString().slice(0, 10);
    filled.date = date;
    cache.set(name, { id: name, dir: from, checklist, filled, date });
  }
  demoCache = cache;
  return cache;
}

function isInternalEphemeralVisit(id: string): boolean {
  return !process.env.NODE_TEST_CONTEXT && /^(?:live-proof-|test-(?:gradium|limits|demo|ch)-)/.test(id);
}

function seedVisitsIfNeeded(): void {
  if (isBrowserState()) return;
  mkdirSync(VISITS, { recursive: true });
  const seedDir = process.env.JAGRO_SEED_DIR;
  if (seedDir && existsSync(seedDir)) {
    try {
      for (const name of readdirSync(seedDir)) {
        const srcSub = join(seedDir, name);
        const dstSub = join(VISITS, name);
        if (statSync(srcSub).isDirectory() && existsSync(join(srcSub, "checklist.json"))) {
          if (!existsSync(dstSub)) {
            cpSync(srcSub, dstSub, { recursive: true });
          } else {
            // Keep seeded template and baseline synchronized across upgrades when untouched by user edits.
            cpSync(join(srcSub, "checklist.json"), join(dstSub, "checklist.json"));
            if (existsSync(join(srcSub, "filled.baseline.json"))) {
              cpSync(join(srcSub, "filled.baseline.json"), join(dstSub, "filled.baseline.json"));
            }
            const srcFilled = join(srcSub, "filled.json");
            const dstFilled = join(dstSub, "filled.json");
            if (existsSync(srcFilled)) {
              let hasOverrides = false;
              if (existsSync(dstFilled)) {
                try {
                  const cur = JSON.parse(readFileSync(dstFilled, "utf8")) as Filled;
                  hasOverrides = Object.keys(cur.overrides ?? {}).length > 0;
                } catch {}
              }
              if (!hasOverrides) cpSync(srcFilled, dstFilled);
            }
          }
          // Ensure filled.baseline.json exists alongside filled.json
          const filledFile = join(dstSub, "filled.json");
          const baselineFile = join(dstSub, "filled.baseline.json");
          if (existsSync(filledFile) && !existsSync(baselineFile)) {
            cpSync(filledFile, baselineFile);
          }
          if (existsSync(filledFile) && clickhouseStatus().ok && !isOffline() && !isDemo()) {
            try {
              void syncVisitToClickHouse(name, dstSub, JSON.parse(readFileSync(filledFile, "utf8")) as Filled);
            } catch {}
          }
        }
      }
    } catch (e) {
      console.error(`Warning seeding visits: ${(e as Error).message}`);
    }
  }
}

export function getAvailableChecklistTemplates(): { id: string; name: string; path: string }[] {
  seedVisitsIfNeeded();
  const templates: { id: string; name: string; path: string }[] = [];
  const seedDir = process.env.JAGRO_SEED_DIR;
  if (seedDir && existsSync(join(seedDir, "reonic-01", "checklist.json"))) {
    templates.push({ id: "reonic-seed", name: "Reonic site visit (PV & Heat Pump)", path: join(seedDir, "reonic-01", "checklist.json") });
  } else if (existsSync(join(VISITS, "reonic-01", "checklist.json"))) {
    templates.push({ id: "reonic-visit", name: "Reonic site visit (PV & Heat Pump)", path: join(VISITS, "reonic-01", "checklist.json") });
  }
  const e17 = join(ROOT, "evals", "visits", "e17-pitch-conflict-reonic", "checklist.json");
  if (existsSync(e17)) {
    templates.push({ id: "reonic-e17", name: "Reonic custom acceptance (e17)", path: e17 });
  }
  const v01 = join(ROOT, "fixtures", "visits", "v01", "checklist.json");
  if (existsSync(v01)) {
    templates.push({ id: "standard-v01", name: "Standard PV site survey (v01)", path: v01 });
  }
  return templates;
}

function visitDir(id: string): string | null {
  seedVisitsIfNeeded();
  const resolved = findVisitDir(id, ROOT, VISITS);
  if (resolved) return resolved;
  if (isDemo() && demoCache?.has(slug(id))) return demoCache.get(slug(id))!.dir;
  return null;
}

function loadVisitFilled(id: string, dir: string, req?: IncomingMessage): Filled | null {
  let base: Filled | null = null;
  const fPath = join(dir, "filled.json");
  if (existsSync(fPath)) {
    try { base = JSON.parse(readFileSync(fPath, "utf8")) as Filled; } catch {}
  } else if (isDemo() && demoCache?.has(id)) {
    base = demoCache.get(id)!.filled;
  } else if (isBrowserState()) {
    base = resolveBaseFilled(dir);
  }
  return base && req ? applyBrowserState(dir, id, base, req) : base;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_HARD_ABORT) {
        overflow = true;
        chunks.length = 0;
        reject(new Error("That file is larger than 10 MB. Nothing was saved."));
        req.destroy();
        return;
      }
      if (size > MAX_UPLOAD) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (overflow) reject(new Error("That file is larger than 10 MB. Nothing was saved."));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

export function page(title: string, body: string, here = ""): string {
  // The stylesheets are inlined, so the font path in tokens.css is made absolute for this server.
  const tokens = readFileSync(join(ROOT, "design", "tokens.css"), "utf8").replace('url("fonts/', 'url("/design/fonts/');
  const link = (href: string, label: string) => `<a href="${href}"${href === here ? ' aria-current="page"' : ""}>${label}</a>`;
  const components = readFileSync(join(ROOT, "design", "components.css"), "utf8");
  return `<!doctype html><html lang="en"${OUTFIT ? ' data-type="outfit"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>
${tokens}
${components}
</style></head><body><header><div><a class="brand" href="/" aria-label="Jagro">${WORDMARK}</a><nav aria-label="Main">${link("/", "Overview")}${link("/visits", "Visits")}${link("/open-causes", "Open causes")}${link("/results", "Results")}${link("/design", "Design system")}</nav></div></header><main>${body}
<footer>Jagro flags what should be looked at. A qualified person decides.</footer></main></body></html>`;
}

/** Every visit in the workspace, with its result when it has one. */
export function loadAll(req?: IncomingMessage): VisitRecord[] {
  if (isBrowserState()) {
    return listAvailableVisitDirs(ROOT, VISITS).map(({ id, dir }) => {
      const filled = loadVisitFilled(id, dir, req);
      let date = filled?.date;
      if (!date) {
        try { date = statSync(join(dir, "checklist.json")).mtime.toISOString().slice(0, 10); } catch {}
      }
      return { id, filled, date: date ?? new Date().toISOString().slice(0, 10) };
    });
  }
  seedVisitsIfNeeded();

  const onDisk = readdirSync(VISITS).filter((v) => !isInternalEphemeralVisit(v) && existsSync(join(VISITS, v, "checklist.json"))).sort().map((id) => {
    const dir = join(VISITS, id);
    const filled = loadVisitFilled(id, dir, req);
    let date = filled?.date;
    if (!date) {
      try { date = statSync(join(dir, "checklist.json")).mtime.toISOString().slice(0, 10); } catch {}
    }
    return { id, filled, date: date ?? new Date().toISOString().slice(0, 10) };
  });
  if (onDisk.length > 0 || !isDemo() || !demoCache) return onDisk;
  return Array.from(demoCache.values()).map((v) => ({ id: v.id, filled: v.filled, date: v.date }));
}

function modeLine(fallback = false): string {
  if (fallback || isBrowserState() || isOffline()) return "Showing saved results.";
  return endpointFor("perceive").ok ? "" : "Showing saved results.";
}

/** Renders the phone sign-in page for hosted Vonage 2FA. */
function loginPage(error = "", phone = ""): string {
  return page(
    "Sign in",
    `<h1>Sign in</h1>
<p class="muted">Enter your phone number to receive a 6-digit verification code by SMS.</p>
${error ? `<p class="notice" role="alert">${esc(error)}</p>` : ""}
<form class="panel" method="post" action="/login">
<div class="field"><label for="phone">Phone number</label><input type="text" id="phone" name="phone" inputmode="tel" autocomplete="tel" placeholder="+491701234567" value="${esc(phone)}" required></div>
<button class="primary" type="submit">Send code</button>
</form>`,
  );
}

/** Renders the 6-digit SMS code verification page for hosted Vonage 2FA. */
function verifyPage(requestId: string, phone = "", error = ""): string {
  return page(
    "Verify code",
    `<h1>Enter verification code</h1>
<p class="muted">${phone ? `Enter the 6-digit code sent to ${esc(phone)}.` : "Enter the 6-digit code sent to your phone."}</p>
${error ? `<p class="notice" role="alert">${esc(error)}</p>` : ""}
<form class="panel" method="post" action="/verify">
<input type="hidden" name="req" value="${esc(requestId)}">
<input type="hidden" name="phone" value="${esc(phone)}">
<div class="field"><label for="code">6-digit code</label><input type="text" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required></div>
<button class="primary" type="submit">Verify</button>
</form>
<p><a href="/login">Use a different phone number</a></p>`,
  );
}

function visitsPage(notice = "", req?: IncomingMessage): string {
  const all = loadAll(req);
  const rows = all.map((v) => {
    let state = "Not filled yet";
    if (v.filled) {
      const answers = Object.values(v.filled.items).filter((i) => i.type !== "Signature");
      const sigs = Object.values(v.filled.items).length - answers.length;
      const filledCount = answers.filter((i) => i.status === "filled").length;
      const open = answers.filter(isOpen).length;
      state = `${filledCount} filled, ${open} open${sigs ? `, ${sigs} ${sigs === 1 ? "signature" : "signatures"}` : ""}, ${v.filled.flags.length} flags`;
    }
    return `<tr><th scope="row"><a href="/visits/${esc(v.id)}">${esc(v.id)}</a></th><td>${esc(state)}</td></tr>`;
  }).join("");
  const templates = getAvailableChecklistTemplates();
  const templateSelect = templates.length
    ? `<div class="field"><label for="template">Checklist template</label><select id="template" name="template">${templates.map((t, idx) => `<option value="${esc(t.id)}"${idx === 0 ? " selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="__custom__">Upload a custom JSON file...</option></select></div><div class="field" id="custom-field" style="display:none"><label for="checklist">Checklist template (JSON)</label><input type="file" id="checklist" accept="application/json,.json"></div>`
    : `<div class="field"><label for="checklist">Checklist template (JSON)</label><input type="file" id="checklist" accept="application/json,.json" required></div>`;

  const modeNote = modeLine();
  return page("Jagro visits", `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<h1>Visits</h1><p class="note">${modeNote ? `${esc(modeNote)} ` : ""}Test visits pair ungrouped photos with a transcript and are not one real house.</p>
${rows ? `<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table></div>` : drawnState("no-visits", "No visits yet.", "Start one below, or load the seven made-up visits.")}
<h2>Start a visit</h2>
<form class="panel" id="new"><div class="field"><label for="name">Visit name</label><input type="text" id="name" name="name" required autocomplete="off" placeholder="e.g. visit-01"></div>
${templateSelect}
<button class="primary" type="submit">Start visit</button> <span id="msg" role="status" class="muted"></span></form>
<form method="post" action="/examples"><button type="submit">Load the seven made-up visits</button> <span class="muted">Fictional homes with saved results. No model call.</span></form>
<script>
const sel = document.getElementById("template");
const customField = document.getElementById("custom-field");
if (sel && customField) {
  sel.addEventListener("change", () => {
    customField.style.display = sel.value === "__custom__" ? "block" : "none";
  });
}
document.getElementById("new").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("name").value;
  const tVal = sel ? sel.value : "__custom__";
  let body = "";
  let url = "/visits?name=" + encodeURIComponent(name);
  if (tVal === "__custom__") {
    const file = document.getElementById("checklist").files[0];
    if (!file) { document.getElementById("msg").textContent = "Choose a checklist JSON file."; return; }
    body = await file.text();
  } else {
    url += "&template=" + encodeURIComponent(tVal);
  }
  const res = await fetch(url, { method: "POST", body: body || undefined });
  const out = await res.json();
  if (res.ok) location.href = "/visits/" + out.id; else document.getElementById("msg").textContent = out.error;
});
</script>`, "/visits");
}

function resultsPage(): string {
  const repPath = join(ROOT, "evals", "report.json");
  if (!existsSync(repPath)) {
    return page("Evaluation results", `<h1>Evaluation results</h1><p class="muted">Scored against ground-truth visits in <code>evals/visits</code>.</p>${drawnState("no-visits", "No evaluation report yet.", "Run make eval to score the pipeline against the test visits and produce this report.")}`, "/results");
  }
  let report: Score;
  try {
    report = JSON.parse(readFileSync(repPath, "utf8")) as Score;
  } catch {
    return page("Evaluation results", `<h1>Evaluation results</h1><p class="notice">Could not parse evals/report.json.</p>`, "/results");
  }
  const tiles = [
    [report.correct_value, "Correct answers", `of ${report.items} items scored`],
    [report.correct_status, "Correct status", `of ${report.items} items scored`],
    [report.conflicts_found, "Conflicts found", `of ${report.conflicts_planted} planted`],
    [report.flags_found, "Expected flags found", `of ${report.flags_expected} expected`],
  ].map(([n, l, d]) => `<div class="tile"><div class="n">${n}</div><div class="l">${l}</div><p class="d">${d}</p></div>`).join("");

  const failRows = report.failures.map((f) => `<tr><th scope="row">${esc(f.visit)}</th><td>${esc(f.item)}</td><td><code>${esc(JSON.stringify(f.expected))}</code></td><td><code>${esc(JSON.stringify(f.got))}</code></td></tr>`).join("");
  const failuresContent = report.failures.length
    ? `<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">Item</th><th scope="col">Expected</th><th scope="col">Got</th></tr></thead><tbody>${failRows}</tbody></table></div>`
    : `<p class="muted">All items and statuses matched. No failures recorded.</p>`;

  return page("Evaluation results", `<h1>Evaluation results</h1>
<p class="muted">Scored against grouped test visits in <code>evals/visits</code> (individual photos paired with transcripts, not one real house). Every number is counted from <code>evals/report.json</code>.</p>
<div class="tiles">${tiles}</div>
<p class="note">${report.flags_extra} extra high flags. ${report.filled_without_evidence} filled without evidence. ${report.model_calls} outside model calls across ${report.visits} test visits.</p>
<h2>Failures</h2>
${failuresContent}`, "/results");
}

function slotsPage(id: string, dir: string, notice = "", uploadLink = "", origin = "", req?: IncomingMessage): string {
  const checklist = JSON.parse(readFileSync(join(dir, "checklist.json"), "utf8")) as Checklist;
  const folder = join(dir, "photos");
  const photos = existsSync(folder) ? readdirSync(folder).filter((f) => IMAGE.test(f)).sort() : [];
  const filled = loadVisitFilled(id, dir, req);
  const v = loadVisit(dir);

  type SlotDef = { itemId: string; itemTitle: string; partId: string; partLabel: string; slotId: string; required: boolean };
  const allSlots: SlotDef[] = [];
  for (const block of checklist.blocks) {
    for (const segment of block.segments) {
      for (const item of segment.items) {
        if (item.type === "Image") {
          for (const part of item.parts ?? []) {
            allSlots.push({
              itemId: item.id,
              itemTitle: item.title ?? item.id,
              partId: part.id,
              partLabel: partLabel(part),
              slotId: `${item.id}:${part.id}`,
              required: (part as { required?: boolean }).required !== false,
            });
          }
        }
      }
    }
  }

  const photosInSlot = new Map<string, string[]>();
  const assignedPhotos = new Set<string>();
  if (filled) {
    for (const s of allSlots) {
      const item = filled.items[s.itemId];
      const slotFiles = item?.slots?.[s.partId] ?? [];
      photosInSlot.set(s.slotId, slotFiles);
      for (const f of slotFiles) assignedPhotos.add(f);
    }
  }

  const unusable: { file: string; reason: string }[] = [];
  for (const p of v.photos) {
    if (!p.obs.quality?.usable || p.obs.quality?.blur) {
      const reason = p.obs.quality?.blur ? "Photo came out blurred" : "Photo quality check failed (unusable)";
      unusable.push({ file: p.file, reason });
    }
  }

  const moveForm = (photo: string, currentSlotId = "") => {
    const options = allSlots.map((s) => `<option value="${esc(s.slotId)}"${s.slotId === currentSlotId ? " selected" : ""}>${esc(s.itemTitle)}: ${esc(s.partLabel)}</option>`).join("");
    return `<form class="fix" method="post" action="/visits/${esc(id)}/slots/move">
<input type="hidden" name="photo" value="${esc(photo)}">
<label for="mv-${esc(photo)}" class="muted" style="font-size:var(--size-small)">Move to:</label>
<select id="mv-${esc(photo)}" name="slot" aria-label="Move ${esc(photo)} to slot">${options}</select>
<button type="submit">Move</button>
</form>`;
  };

  const photoThumb = (f: string) => existsSync(join(folder, f))
    ? `<a href="/visits/${esc(id)}/photos/${esc(f)}"><img src="/visits/${esc(id)}/photos/${esc(f)}" alt="Photo ${esc(f)}" loading="lazy"></a>`
    : `<span class="reason">Read earlier, file not kept here.</span>`;

  const slotCards = allSlots.map((s) => {
    const files = photosInSlot.get(s.slotId) ?? [];
    const photoList = files.length
      ? `<div class="slot-photos">${files.map((f) => `<div class="slot-photo-item">${photoThumb(f)}<span>${esc(f)}</span>${moveForm(f, s.slotId)}</div>`).join("")}</div>`
      : `<p class="muted">No photo assigned yet${s.required ? " (required)" : ""}.</p>`;
    const smsForm = (process.env.JAGRO_ENABLE_HOMEOWNER_SMS === "1" && !isDemo() && vonageSmsStatus({ demo: isDemo(), offline: isOffline() }).enabled)
      ? `<form method="post" action="/visits/${esc(id)}/slots/${encodeURIComponent(s.slotId)}/sms" style="margin-top:0.5rem;display:flex;gap:0.5rem;flex-wrap:wrap"><input type="tel" name="phone" placeholder="+49..." required><button type="submit">Send upload link via SMS</button></form>`
      : "";
    const linkForm = !isDemo()
      ? `<form method="post" action="/visits/${esc(id)}/slots/${encodeURIComponent(s.slotId)}/link" style="margin-top:0.5rem"><button type="submit">Create one-time upload link</button></form>`
      : "";
    return `<div class="slot-card"><div class="row" style="justify-content:space-between;align-items:center"><h3>${esc(s.itemTitle)}: ${esc(s.partLabel)}</h3><span class="state ${files.length ? "ok" : s.required ? "severe" : "mild"}">${files.length ? `${files.length} photo${files.length > 1 ? "s" : ""}` : s.required ? "Missing" : "Optional"}</span></div>${photoList}${smsForm}${linkForm}</div>`;
  }).join("");

  const unusableList = unusable.length
    ? `<div class="slot-photos">${unusable.map((u) => `<div class="slot-photo-item">${photoThumb(u.file)}<span>${esc(u.file)}</span><p class="reason" style="margin:0">${esc(u.reason)}</p>${moveForm(u.file)}</div>`).join("")}</div>`
    : `<p class="muted">All uploaded photos are usable.</p>`;

  const unplaced = photos.filter((f) => !assignedPhotos.has(f) && !unusable.some((u) => u.file === f));
  const unplacedSection = unplaced.length
    ? `<h2>Unassigned photos</h2><div class="slot-photos">${unplaced.map((f) => `<div class="slot-photo-item">${photoThumb(f)}<span>${esc(f)}</span>${moveForm(f)}</div>`).join("")}</div>`
    : "";

  const fullUploadUrl = uploadLink && uploadLink.startsWith("/u/") ? `${origin}${uploadLink}` : "";
  const linkBanner = fullUploadUrl
    ? `<section class="panel" aria-label="One-time homeowner upload link"><div class="row" style="justify-content:space-between;align-items:center;gap:var(--space-3);flex-wrap:wrap"><div style="flex:1 1 18rem;min-width:0"><h2 style="margin-top:0">One-time homeowner upload link</h2><p class="muted">Valid once for 24 hours. Share this link or scan the QR code.</p><div class="row" style="gap:var(--space-1);flex-wrap:wrap;align-items:center"><input type="text" id="upload-link-url" readonly value="${esc(fullUploadUrl)}" aria-label="One-time upload link URL" style="flex:1 1 14rem;min-width:0"><button type="button" id="copy-upload-link">Copy link</button><a class="button" href="${esc(uploadLink)}">Open upload form</a><span id="copy-upload-msg" class="muted" role="status"></span></div></div><div style="flex:0 0 auto">${renderQrSvg(fullUploadUrl)}</div></div></section>
<script>
const copyBtn = document.getElementById("copy-upload-link");
if (copyBtn) {
  copyBtn.addEventListener("click", async () => {
    const input = document.getElementById("upload-link-url");
    const status = document.getElementById("copy-upload-msg");
    if (!input) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(input.value);
      } else {
        input.select();
        document.execCommand("copy");
      }
      if (status) status.textContent = "Copied.";
    } catch {
      input.select();
      if (status) status.textContent = "Selected. Press Ctrl+C or Cmd+C.";
    }
  });
}
</script>`
    : "";
  return page(`Photo slots - ${id}`, `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}${linkBanner}
<p><a href="/visits/${esc(id)}">Back to visit ${esc(id)}</a></p>
<h1>Photo slots: ${esc(checklist.name ?? id)}</h1>
<p class="muted">Photos grouped by upload slot. Move photos between slots without re-perceiving.</p>
<h2>Slots</h2>
<div class="slots-grid">${slotCards}</div>
<h2>Unusable photos</h2>
<p class="muted">Photos that failed quality checks. You may override and move them into a slot if needed.</p>
${unusableList}
${unplacedSection}`, "/visits");
}

function evidenceHtml(e: Evidence, id: string, dir: string): string {
  if (e.type === "photo" && !existsSync(join(dir, "photos", safeName(e.ref)))) return `<li class="ev"><span>Photo ${esc(e.ref)}. Read earlier, file not kept here.</span></li>`;
  if (e.type === "photo") return `<li class="ev"><a href="/visits/${esc(id)}/photos/${esc(e.ref)}"><img src="/visits/${esc(id)}/photos/${esc(e.ref)}" alt="Photo ${esc(e.ref)}" loading="lazy"></a><span>Photo ${esc(e.ref)}</span></li>`;
  if (e.type === "transcript") {
    const t = Math.floor(e.timeSeconds);
    return `<li class="ev"><span>Said at ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}: "${esc(e.quote)}"</span></li>`;
  }
  return `<li class="ev"><span>${e.type === "human" ? "Decided by a person" : esc(e.ref)}</span></li>`;
}

function itemEvidenceHtml(evidenceList: Evidence[], id: string, dir: string): string {
  const seenPhotos = new Set<string>();
  const photoEv: { ref: string; exists: boolean }[] = [];
  const otherEv: Evidence[] = [];

  for (const e of evidenceList) {
    if (e.type === "photo") {
      const ref = safeName(e.ref);
      if (!seenPhotos.has(ref)) {
        seenPhotos.add(ref);
        const exists = existsSync(join(dir, "photos", ref));
        photoEv.push({ ref: e.ref, exists });
      }
    } else {
      otherEv.push(e);
    }
  }

  const items: string[] = [];
  if (photoEv.length > 0) {
    if (photoEv.length === 1) {
      const p = photoEv[0];
      if (p.exists) {
        items.push(`<li class="ev"><a href="/visits/${esc(id)}/photos/${esc(p.ref)}"><img src="/visits/${esc(id)}/photos/${esc(p.ref)}" alt="Photo ${esc(p.ref)}" loading="lazy"></a><span>Photo ${esc(p.ref)}</span></li>`);
      } else {
        items.push(`<li class="ev"><span>Photo ${esc(p.ref)}. Read earlier, file not kept here.</span></li>`);
      }
    } else {
      const thumbs = photoEv.map((p) => p.exists
        ? `<a href="/visits/${esc(id)}/photos/${esc(p.ref)}" title="Photo ${esc(p.ref)}"><img src="/visits/${esc(id)}/photos/${esc(p.ref)}" alt="Photo ${esc(p.ref)}" loading="lazy"></a>`
        : `<span>Photo ${esc(p.ref)} (file not kept)</span>`
      ).join("");
      const names = photoEv.map((p) => esc(p.ref)).join(", ");
      items.push(`<li class="ev"><div class="thumbs">${thumbs}</div><span>Photos: ${names}</span></li>`);
    }
  }

  for (const e of otherEv) {
    items.push(evidenceHtml(e, id, dir));
  }

  return items.length ? `<ul>${items.join("")}</ul>` : `<span class="muted">No evidence</span>`;
}

function fixForm(id: string, itemId: string, item: FilledItem, source: Item | undefined): string {
  if (item.type === "Image" || item.type === "Signature") return "";
  const parts = source?.parts ?? [];
  let control = `<input type="text" name="value" aria-label="Answer for ${esc(item.title)}" value="${esc(typeof item.value === "string" ? item.value : "")}">`;
  if (item.type === "Radio" && parts.length) control = `<select name="value" required aria-label="Answer for ${esc(item.title)}">${item.partIds?.length ? "" : `<option value="">Choose an answer</option>`}${parts.map((p) => `<option value="${esc(p.id)}"${item.partIds?.includes(p.id) ? " selected" : ""}>${esc(partLabel(p))}</option>`).join("")}</select>`;
  if (item.type === "Checkbox" && parts.length) control = parts.map((p) => `<label><input type="checkbox" name="value" value="${esc(p.id)}"${item.partIds?.includes(p.id) ? " checked" : ""}>${esc(partLabel(p))}</label>`).join("");
  const phraseInput = item.status === "needs human" || item.status === "conflict" ? `<input type="text" name="phrase" placeholder="Transcript phrase to learn" class="learn-phrase">` : "";
  return `<form class="fix" method="post" action="/visits/${esc(id)}/correct"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="${esc(item.type)}">${control}${phraseInput}<button type="submit">Save answer</button></form>`;
}

function visitPage(id: string, dir: string, notice = "", req?: IncomingMessage): string {
  if (!notice && lastFillNotice.has(id)) {
    notice = lastFillNotice.get(id)!;
    lastFillNotice.delete(id);
  }
  const isFilling = activeFills.has(id);
  if (isFilling && !notice) {
    notice = "Filling checklist from your photos and transcript. This page updates automatically in a few seconds.";
  }
  const checklist = JSON.parse(readFileSync(join(dir, "checklist.json"), "utf8")) as Checklist;
  const source = new Map(checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).map((i) => [i.id, i]));
  const folder = join(dir, "photos");
  const photos = existsSync(folder) ? readdirSync(folder).filter((f) => IMAGE.test(f)).sort() : [];
  const hasTranscript = existsSync(join(dir, "transcript.json"));
  const read = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".observations.json")).length : 0;
  const filled = loadVisitFilled(id, dir, req);
  let result = `<p>Nothing filled yet. Add your photos and the transcript, then fill the checklist.</p>`;
  let band = "";
  let aloud = "";
  if (filled) {
    // Backfill block/segment location metadata for legacy saved results so repeated item titles show their section.
    for (const block of checklist.blocks ?? []) {
      for (const seg of block.segments ?? []) {
        for (const item of seg.items ?? []) {
          const entry = filled.items[item.id];
          if (entry) {
            if (!entry.block) entry.block = block.name;
            if (!entry.segment) entry.segment = seg.name;
          }
        }
      }
    }
    const all = filled.order.map((k) => [k, filled.items[k]] as const);
    const answers = all.filter(([, i]) => i.type !== "Signature");
    const sigs = all.length - answers.length;
    const open = answers.filter(([, i]) => isOpen(i));
    const count = (s: string) => answers.filter(([, i]) => i.status === s).length;
    const table = (rows: typeof all, anchor: string) => `<div class="scroll"><table><thead><tr><th scope="col">Item</th><th scope="col">Answer</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead><tbody>${rows.map(([k, i]) => {
      const value = i.value === null || (Array.isArray(i.value) && !i.value.length) ? `<span class="muted">No answer</span>` : esc(Array.isArray(i.value) ? i.value.join(", ") : i.value);
      const isHumanDecided = i.evidence.some((e) => e.type === "human") || Boolean(filled.overrides && k in filled.overrides);
      const statusBadge = isHumanDecided
        ? `<span class="state ok">Decided by a person</span>`
        : `<span class="state ${STATUS[i.status].cls}">${STATUS[i.status].word}</span>`;
      return `<tr id="${anchor}${esc(k)}"><th scope="row">${esc(displayItemTitle(k, filled))}</th><td>${value}${i.reason ? `<p class="reason">${esc(i.reason)}</p>` : ""}${fixForm(id, k, i, source.get(k))}</td><td>${statusBadge}</td><td>${itemEvidenceHtml(i.evidence, id, dir)}</td></tr>`;
    }).join("")}</tbody></table></div>`;
    const flags = filled.flags.map((f, idx) => {
      const isSeen = Boolean(filled.seenFlags?.includes(f.rule) || filled.seenFlags?.includes(idx) || filled.seenFlags?.includes(String(idx)));
      const seenStatus = isSeen ? `<span class="state seen">Seen</span>` : `<form method="post" action="/visits/${esc(id)}/flags/seen" style="display:inline"><input type="hidden" name="rule" value="${esc(f.rule)}"><input type="hidden" name="index" value="${idx}"><button type="submit">Mark as seen</button></form>`;
      const sourceLink = f.source ? (/^https?:\/\//.test(f.source) ? `<a href="${esc(f.source)}" target="_blank" rel="noopener noreferrer">${esc(f.source)}</a>` : esc(f.source)) : "";
      return `<li><span class="state ${f.level === "high" ? "severe" : f.level === "medium" ? "mild" : "ok"}">${f.level === "high" ? "High" : f.level === "medium" ? "Medium" : "Low"}</span><div><p>${esc(f.text)}</p>${itemEvidenceHtml(f.evidence, id, dir)}${sourceLink ? `<p class="reason">Rule source: ${sourceLink}</p>` : ""}<div style="margin-top:var(--space-1)">${seenStatus}</div></div></li>`;
    }).join("");
    band = beforeYouLeave(filled);
    const cachedAloud = isHostedDemo() && findCachedSpeech(beforeYouLeaveSpeech(filled), undefined, join(dir, ".cache", "gradium")) !== null;
    if (!isOffline() && !isDemo() && (gradiumStatus().ok || cachedAloud)) {
      aloud = `<div class="row" style="margin-bottom:var(--space-2)"><button type="button" id="read-aloud">Read before-you-leave list aloud</button><span id="aloud-msg" class="muted" role="status"></span><audio id="aloud-player" hidden></audio></div>`;
    }
    result = `<p class="muted">${count("filled")} filled, ${count("conflict")} conflict, ${count("needs human")} need a person, ${count("missing")} missing${sigs ? `, ${sigs} ${sigs === 1 ? "signature" : "signatures"}` : ""}.</p>
<h2>Flags for the planner</h2>${flags ? `<ul class="flags">${flags}</ul>` : `<p class="muted">No flags.</p>`}
<h2>Needs your attention</h2>${open.length ? table(open, "open-") : `<p class="muted">Nothing left open.</p>`}
<h2>The whole checklist</h2>${table(all, "")}
<h2>How this was produced</h2><div class="panel"><ul>${Object.entries(filled.stages).map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${esc(v)}</li>`).join("")}</ul><p class="reason">Outside calls in the last run: ${filled.usage.model_calls} model, ${filled.usage.search_calls} search. <a href="/visits/${esc(id)}/filled.json">Download the filled checklist (JSON)</a></p></div>`;
  }
  const hasBaseline = existsSync(join(dir, "filled.baseline.json")) || isHostedDemo() || isBrowserState();
  const resetBtn = hasBaseline
    ? `<form method="post" action="/visits/${esc(id)}/reset" style="display:inline"><button type="submit">Reset demo visit</button></form>`
    : "";

  const modeNote = modeLine();
  return page(`Visit ${id}`, `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<p><a href="/visits">All visits</a></p><h1>${esc(checklist.name ?? id)}</h1>
${band}${aloud}${modeNote ? `<p class="note">${esc(modeNote)}</p>` : ""}
<div class="panel"><div class="row">
<div><label for="photos">Add photos</label><input type="file" id="photos" accept="image/*" multiple></div>
<div><label for="transcript">${hasTranscript ? "Replace the transcript (JSON)" : "Add the transcript (JSON)"}</label><input type="file" id="transcript" accept="application/json,.json"></div>
<form method="post" action="/visits/${esc(id)}/fill"><button class="primary" type="submit">Fill checklist</button></form>
<a class="button" href="/visits/${esc(id)}/slots">Photo slots</a>
${resetBtn}</div>
<p class="reason" id="msg" role="status">${photos.length} photo files${read > photos.length ? `, ${read} photos read earlier` : ""}, ${hasTranscript ? "transcript added" : "no transcript"}.</p>
<div class="thumbs">${photos.map((f) => `<a href="/visits/${esc(id)}/photos/${esc(f)}"><img src="/visits/${esc(id)}/photos/${esc(f)}" alt="Photo ${esc(f)}" loading="lazy"></a>`).join("")}</div></div>
${result}
<script>
const say = (t) => (document.getElementById("msg").textContent = t);${activeFills.has(id) ? '\nsetTimeout(() => location.reload(), 3000);' : ''}
async function send(input, url) {
  if (input.id === "photos" && input.files.length > 15) { say("A visit can hold at most 15 photos. Nothing was saved."); return; }
  for (const file of input.files) {
    if (input.id === "photos" && file.size > 10 * 1024 * 1024) { say(file.name + " is larger than 10 MB. Nothing was saved."); return; }
    say("Saving " + file.name);
    let target = url(file);
    if (location.hostname.endsWith(".vercel.app") && input.id === "photos" && file.size > 4 * 1024 * 1024) {
      target = "/upload-proxy" + target;
    }
    const res = await fetch(target, { method: "PUT", body: file });
    if (!res.ok) { say((await res.json()).error); return; }
  }
  location.reload();
}
document.getElementById("photos").addEventListener("change", (e) => send(e.target, (f) => "/visits/${esc(id)}/photos/" + encodeURIComponent(f.name)));
document.getElementById("transcript").addEventListener("change", (e) => send(e.target, () => "/visits/${esc(id)}/transcript"));
const readAloudBtn = document.getElementById("read-aloud");
if (readAloudBtn) {
  readAloudBtn.addEventListener("click", async () => {
    const player = document.getElementById("aloud-player");
    const msg = document.getElementById("aloud-msg");
    readAloudBtn.disabled = true;
    if (msg) msg.textContent = "Preparing audio...";
    try {
      const res = await fetch("/visits/${esc(id)}/aloud", { method: "POST" });
      if (!res.ok) { if (msg) msg.textContent = await res.text(); return; }
      const blob = await res.blob();
      if (player.src && player.src.startsWith("blob:")) URL.revokeObjectURL(player.src);
      player.src = URL.createObjectURL(blob);
      player.hidden = false;
      if (msg) msg.textContent = "";
      await player.play();
    } catch {
      if (msg) msg.textContent = "Could not play audio.";
    } finally {
      readAloudBtn.disabled = false;
    }
  });
}
</script>`, "/visits");
}

async function runFill(dir: string, overrides: Record<string, unknown>, offline: boolean, slotOverrides?: Record<string, string>, seenFlags?: (number | string)[]): Promise<Filled> {
  const fPath = join(dir, "filled.json");
  const previous = existsSync(fPath) ? (JSON.parse(readFileSync(fPath, "utf8")) as Filled) : null;
  const sOverrides = slotOverrides ?? previous?.slotOverrides;
  const sFlags = seenFlags ?? previous?.seenFlags;
  const date = previous?.date;
  const filled = await fill(rel(dir), { offline: offline || isOffline(), overrides, slotOverrides: sOverrides, seenFlags: sFlags, date });
  writeFileSync(fPath, JSON.stringify(filled, null, 2));
  return filled;
}

let clickhouseEnsured = false;

/** Saves a filled visit to ClickHouse when enabled, logging failures without breaking the fill. */
async function syncVisitToClickHouse(id: string, dir: string, filled: Filled): Promise<void> {
  if (isOffline() || isDemo() || !clickhouseStatus().ok) return;
  if (process.env.NODE_TEST_CONTEXT && !/(127\.0\.0\.1|localhost)/.test(process.env.CLICKHOUSE_URL || "")) return;
  try {
    let visitDate = filled.date;
    if (!visitDate) {
      try { visitDate = statSync(join(dir, "checklist.json")).mtime.toISOString().slice(0, 10); } catch {}
    }
    if (!clickhouseEnsured || process.env.NODE_TEST_CONTEXT) {
      await ensureClickHouseTables();
      clickhouseEnsured = true;
    }
    await saveVisitToClickHouse(id, visitDate ?? new Date().toISOString().slice(0, 10), filled);
  } catch (err) {
    console.error(`ClickHouse save warning for ${id}: ${(err as Error).message}`);
  }
}

/** Loads visits for the overview queue from ClickHouse when available, falling back to local files. */
async function loadOverviewVisits(from: string, to: string, req?: IncomingMessage): Promise<{ visits: VisitRecord[]; sourceNote: string }> {
  let visits: VisitRecord[] | null = null;
  let fromClickHouse = false;
  if (!isOffline() && !isDemo() && !isBrowserState() && clickhouseStatus().ok) {
    try {
      const rows = await loadVisitsFromClickHouse({
        from: from || undefined,
        to: to || undefined,
      });
      if (rows.length > 0) {
        visits = rows.map((r) => ({ id: r.id, date: r.date, filled: r.filled }));
        fromClickHouse = true;
      }
    } catch (err) {
      console.error(`ClickHouse query warning: ${(err as Error).message}`);
    }
  }
  if (!visits) {
    visits = loadAll(req);
  } else if (process.env.JAGRO_SEED_DIR) {
    const seenIds = new Set(visits.map((v) => v.id));
    for (const localVisit of loadAll(req)) {
      if (!seenIds.has(localVisit.id)) visits.push(localVisit);
    }
  }
  visits = visits.filter((v) => !isInternalEphemeralVisit(v.id));
  if (from || to) {
    visits = visits.filter((v) => {
      const d = v.filled?.date ?? v.date ?? new Date().toISOString().slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
  }
  const sourceNote = fromClickHouse ? "Reading from ClickHouse." : "Reading from local files.";
  return { visits, sourceNote };
}

function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/html; charset=utf-8", extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store, no-cache, must-revalidate",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; media-src 'self' blob:",
    ...extra,
  }).end(body);
}
const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, JSON.stringify(data), "application/json");
const redirect = (res: ServerResponse, to: string) => send(res, 303, "", "text/plain", { location: to });

function requestOrigin(req: IncomingMessage): string {
  const fwdProto = req.headers["x-forwarded-proto"];
  const fwdHost = req.headers["x-forwarded-host"];
  const host = (Array.isArray(fwdHost) ? fwdHost[0] : fwdHost)?.split(",")[0].trim() || req.headers.host || "localhost";
  const proto = (Array.isArray(fwdProto) ? fwdProto[0] : fwdProto)?.split(",")[0].trim()
    || (host.endsWith(".beam.cloud") || host.endsWith(".vercel.app") ? "https" : "http");
  return `${proto}://${host}`;
}

function denyDemo(req: IncomingMessage, res: ServerResponse) {
  const msg = "This workspace is in read-only demo mode. Changes are disabled.";
  if (req.headers.accept?.includes("application/json")) {
    return json(res, 403, { error: msg });
  }
  return send(res, 403, msg, "text/plain");
}

function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const raw = process.env.JAGRO_ALLOWED_ORIGINS ?? "";
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {}
  }
  return allowed;
}

function isOriginAllowed(originHeader: string, req: IncomingMessage): boolean {
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  const directHost = req.headers.host?.trim();
  if (directHost && parsed.host === directHost) return true;
  if (process.env.VERCEL === "1") {
    const fwdHost = req.headers["x-forwarded-host"];
    const vercelHost = (Array.isArray(fwdHost) ? fwdHost[0] : fwdHost)?.split(",")[0].trim();
    if (vercelHost && parsed.host === vercelHost) return true;
  }
  return getAllowedOrigins().has(parsed.origin);
}

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (isDemo() && !demoCache) {
    await getDemoVisits();
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";
  // Requests that change something must come from this page, not from another site open in the browser.
  if (method !== "GET" && method !== "HEAD") {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    if (origin && !isOriginAllowed(origin, req)) {
      return json(res, 403, { error: "That request came from another site and was refused." });
    }
  }
  const routeCtx: RouteContext = {
    req,
    res,
    url,
    path,
    method,
    root: ROOT,
    dataDir: DATA_DIR,
    visitsDir: VISITS,
    isOffline: isOffline(),
    isDemo: isDemo(),
    isHosted: isHosted(),
    isHostedDemo: isHostedDemo(),
    send,
    json,
    redirect,
    page,
    readBody,
  };
  if ((path[0] === "site" || (path.length === 1 && path[0] === "healthz")) && await runRoutes(PUBLIC_ROUTES, routeCtx)) return;
  let isFallback = false;
  const upstreamUrl = getUpstreamUrl();
  if (upstreamUrl) {
    if (await tryProxyToUpstream(req, res, upstreamUrl, readBody)) return;
    isFallback = true;
  }
  if (await runRoutes(PUBLIC_ROUTES, routeCtx)) return;
  const authEnabled = !isOffline() && !isHostedDemo() && !isPublicLive() && vonageStatus({ hosted: isHosted(), demo: isDemo() || isHostedDemo() }).enabled;
  if (path[0] === "login" && path.length === 1) {
    if (!authEnabled) return redirect(res, "/");
    if (method === "GET") return send(res, 200, loginPage());
    if (method === "POST") {
      const form = new URLSearchParams((await readBody(req)).toString("utf8"));
      const phone = (form.get("phone") ?? "").trim();
      if (!phone) return send(res, 400, loginPage("Enter your phone number.", phone));
      try {
        const { requestId } = await startVerify(phone);
        return redirect(res, `/verify?req=${encodeURIComponent(requestId)}&phone=${encodeURIComponent(phone)}`);
      } catch (err) {
        return send(res, 502, loginPage((err as Error).message, phone));
      }
    }
    return send(res, 405, "That action is not available here.", "text/plain");
  }
  if (path[0] === "verify" && path.length === 1) {
    if (!authEnabled) return redirect(res, "/");
    if (method === "GET") {
      return send(res, 200, verifyPage(url.searchParams.get("req") ?? "", url.searchParams.get("phone") ?? ""));
    }
    if (method === "POST") {
      const form = new URLSearchParams((await readBody(req)).toString("utf8"));
      const reqId = (form.get("req") ?? "").trim();
      const phone = (form.get("phone") ?? "").trim();
      const code = (form.get("code") ?? "").trim();
      if (!reqId || !code) return send(res, 400, verifyPage(reqId, phone, "Enter the 6-digit code."));
      try {
        const result = await checkVerify(reqId, code);
        if (result.verified) {
          const token = signSession({ phone, verified: true, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 }, getSessionSecret());
          return send(res, 303, "", "text/plain", {
            location: "/",
            "set-cookie": `jagro_session=${token}; HttpOnly; SameSite=Lax; Path=/`,
          });
        }
        return send(res, 401, verifyPage(reqId, phone, "The code did not match. Try again."));
      } catch {
        return send(res, 502, verifyPage(reqId, phone, "The verification service could not be reached. Try again."));
      }
    }
    return send(res, 405, "That action is not available here.", "text/plain");
  }
  const isPublicAsset = path.join("/") === "favicon.svg" || (path[0] === "design" && path[1] === "fonts");
  if (authEnabled && !isPublicAsset) {
    const session = verifySession(req.headers.cookie ?? "", getSessionSecret());
    if (!session) {
      if (method === "GET") return send(res, 302, "", "text/plain", { location: "/login" });
      return json(res, 401, { error: "Sign in required." });
    }
  }
  try {
    if (await runRoutes(WORKSPACE_ROUTES, routeCtx)) return;
  } catch (err) {
    console.error("WORKSPACE_ROUTES Error:", err);
    throw err;
  }
  if (method === "GET" && path.length === 0) {
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "";
    const { visits, sourceNote } = await loadOverviewVisits(from, to, req);
    const noteText = [modeLine(isFallback), sourceNote].filter(Boolean).join(" ");
    return send(res, 200, page("Jagro overview", dashboardHtml(summarize(visits), noteText, isDemo(), from, to), "/"));
  }
  if (method === "GET" && path[0] === "results" && path.length === 1) return send(res, 200, resultsPage());
  if (method === "GET" && path[0] === "design" && path.length === 1) return send(res, 200, page("Jagro design system", designHtml(readFileSync(join(ROOT, "design", "tokens.css"), "utf8")), "/design"));
  if (method === "GET" && path.join("/") === "favicon.svg") return send(res, 200, MARK_FILE, "image/svg+xml");
  if (method === "GET" && path.join("/") === "design/fonts/outfit-variable.woff2" && OUTFIT) return send(res, 200, readFileSync(join(ROOT, "design", "fonts", "outfit-variable.woff2")), "font/woff2", { "cache-control": "max-age=86400" });
  if (method === "GET" && path[0] === "visits" && path.length === 1) return send(res, 200, visitsPage(url.searchParams.get("notice") ?? "", req));
  if (method === "POST" && path[0] === "examples") {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    // The made-up visits from the repository, filled from their saved results. Nothing is sent anywhere.
    const sources: [string, string][] = [["example", join(ROOT, "fixtures", "visits", "v01")]];
    const evals = join(ROOT, "evals", "visits");
    if (existsSync(evals)) for (const name of readdirSync(evals).sort()) sources.push([slug(name), join(evals, name)]);
    for (const [name, from] of sources) {
      const dir = join(VISITS, name);
      if (!existsSync(dir)) cpSync(from, dir, { recursive: true });
      if (!existsSync(join(dir, "filled.json"))) await runFill(dir, {}, true);
    }
    return redirect(res, "/");
  }
  if (method === "POST" && path[0] === "visits" && path.length === 1) {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    const id = slug(url.searchParams.get("name") ?? "");
    if (!id) return json(res, 400, { error: "Give the visit a name with letters or numbers." });
    if (existsSync(join(VISITS, id))) return json(res, 409, { error: `A visit named ${id} already exists. Nothing was changed.` });
    let checklist: Checklist;
    const templateId = url.searchParams.get("template");
    const rawBody = (await readBody(req)).toString("utf8").trim();
    if (templateId && !rawBody) {
      const match = getAvailableChecklistTemplates().find((t) => t.id === templateId);
      if (match && existsSync(match.path)) {
        checklist = JSON.parse(readFileSync(match.path, "utf8")) as Checklist;
      } else {
        return json(res, 400, { error: "Unknown checklist template." });
      }
    } else {
      try { checklist = JSON.parse(rawBody); } catch { return json(res, 400, { error: "That file is not valid JSON. Nothing was saved." }); }
    }
    if (!Array.isArray(checklist?.blocks)) return json(res, 400, { error: "That file has no blocks, so it is not a checklist template. Nothing was saved." });
    mkdirSync(join(VISITS, id, "photos"), { recursive: true });
    writeFileSync(join(VISITS, id, "checklist.json"), JSON.stringify(checklist, null, 2));
    return json(res, 201, { id });
  }
  if (path[0] !== "visits" || !path[1]) return send(res, 404, page("Not found", drawnState("not-found", "Nothing at this address.", "The visit may have been renamed.", `<a class="button" href="/visits">All visits</a>`, "h1")));
  const id = slug(path[1]);
  const dir = visitDir(id);
  if (!dir) return send(res, 404, page("Not found", drawnState("not-found", `No visit named ${esc(id)}.`, "It may have been renamed.", `<a class="button" href="/visits">All visits</a>`, "h1")));

  if (method === "DELETE" && path.length === 2) {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    if (id === "reonic-01") return json(res, 403, { error: "Featured visit reonic-01 cannot be deleted." });
    rmSync(dir, { recursive: true, force: true });
    try { await deleteVisitFromClickHouse(id); } catch {}
    return json(res, 200, { deleted: id });
  }
  if (method === "GET" && path.length === 2) return send(res, 200, visitPage(id, dir, url.searchParams.get("notice") ?? "", req));
  if (method === "GET" && path.length === 3 && path[2] === "slots") return send(res, 200, slotsPage(id, dir, url.searchParams.get("notice") ?? "", url.searchParams.get("upload_link") ?? "", requestOrigin(req), req));
  if (method === "GET" && path[2] === "filled.json") {
    const filled = loadVisitFilled(id, dir, req);
    if (filled) return json(res, 200, filled);
    if (activeFills.has(id)) return json(res, 202, { status: "filling" });
    return send(res, 404, "Not found", "text/plain");
  }
  if (method === "GET" && path[2] === "photos" && path[3]) {
    const file = join(dir, "photos", safeName(path[3]));
    if (!IMAGE.test(file) || !existsSync(file)) return send(res, 404, "No such photo.", "text/plain");
    return send(res, 200, readFileSync(file), TYPES[file.split(".").pop()!.toLowerCase()]);
  }
  if (method === "PUT" && path[2] === "photos" && path[3]) {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    const name = safeName(path[3]);
    if (!IMAGE.test(name)) return json(res, 400, { error: `${name} is not a photo this tool reads (jpg, png, webp, heic). Nothing was saved.` });
    const declaredLen = Number(req.headers["content-length"] || 0);
    if (declaredLen > MAX_PHOTO_BYTES) {
      req.resume();
      return json(res, 413, { error: "That file is larger than 10 MB. Nothing was saved." });
    }
    const photosDir = join(dir, "photos");
    mkdirSync(photosDir, { recursive: true });
    const existingPhotos = readdirSync(photosDir).filter((f) => IMAGE.test(f));
    if (!existingPhotos.includes(name) && existingPhotos.length >= MAX_PHOTOS_PER_VISIT) {
      return json(res, 400, { error: `A visit can hold at most ${MAX_PHOTOS_PER_VISIT} photos. Nothing was saved.` });
    }
    let bodyBuf: Buffer;
    try {
      bodyBuf = await readBody(req);
    } catch (e) {
      return json(res, 413, { error: (e as Error).message });
    }
    if (bodyBuf.length > MAX_PHOTO_BYTES) {
      return json(res, 413, { error: "That file is larger than 10 MB. Nothing was saved." });
    }
    writeFileSync(join(photosDir, name), bodyBuf);
    return json(res, 201, { saved: name });
  }
  if (method === "PUT" && path[2] === "transcript") {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    let t: { segments?: unknown };
    try { t = JSON.parse((await readBody(req)).toString("utf8")); } catch { return json(res, 400, { error: "That transcript is not valid JSON. Nothing was saved." }); }
    if (!Array.isArray(t?.segments)) return json(res, 400, { error: "That transcript has no segments list. Nothing was saved." });
    writeFileSync(join(dir, "transcript.json"), JSON.stringify(t, null, 2));
    // Saved facts belonged to the old transcript. They are removed so the next fill reads the new one.
    rmSync(join(dir, "facts.json"), { force: true });
    return json(res, 201, { saved: "transcript.json" });
  }

  if (method === "POST" && path[2] === "slots" && path[3] === "move") {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const photo = form.get("photo") ?? "";
    const slot = form.get("slot") ?? "";
    if (!photo || !slot) return redirect(res, `/visits/${id}/slots?notice=${encodeURIComponent("Choose a photo and target slot.")}`);
    const fPath = join(dir, "filled.json");
    if (!existsSync(fPath)) return redirect(res, `/visits/${id}/slots?notice=${encodeURIComponent("Fill the checklist first.")}`);
    const previous = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    const slotOverrides = { ...(previous.slotOverrides ?? {}), [photo]: slot };
    const visit = loadVisit(rel(dir));
    const { mapping, rules } = loadConfig();
    const template = readTemplateMapping(rel(dir));
    const { items, order, facts } = reconcile(visit, mapping, previous.overrides ?? {}, template, slotOverrides);
    const flags = flag(rules, { facts, photos: visit.photos, items });
    const updated: Filled = { ...previous, items, order, flags, slotOverrides };
    writeFileSync(fPath, JSON.stringify(updated, null, 2));
    return redirect(res, `/visits/${id}/slots?notice=${encodeURIComponent(`Moved ${photo} to slot.`)}`);
  }

  if (method === "POST" && path[2] === "flags" && path[3] === "seen") {
    if (isDemo() && !isBrowserState()) return denyDemo(req, res);
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const rule = form.get("rule") ?? "";
    const index = form.get("index") ?? "";
    if (isBrowserState()) {
      const map = readBrowserStateMap(req.headers.cookie ?? "");
      const cur = map[id] ?? {};
      const seen = new Set(cur.seenFlags ?? []);
      if (rule) seen.add(rule);
      if (index !== "") seen.add(Number(index));
      map[id] = { ...cur, seenFlags: Array.from(seen) };
      return send(res, 303, "", "text/plain", {
        location: `/visits/${id}#flags`,
        "set-cookie": buildBrowserStateCookie(map),
      });
    }
    const fPath = join(dir, "filled.json");
    if (!existsSync(fPath)) return redirect(res, `/visits/${id}?notice=${encodeURIComponent("Visit is not filled yet.")}`);
    const filled = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    const seen = new Set(filled.seenFlags ?? []);
    if (rule) seen.add(rule);
    if (index !== "") seen.add(Number(index));
    filled.seenFlags = Array.from(seen);
    writeFileSync(fPath, JSON.stringify(filled, null, 2));
    return redirect(res, `/visits/${id}#flags`);
  }

  if (method === "POST" && path.length === 3 && path[2] === "aloud") {
    if (isDemo()) return denyDemo(req, res);
    if (isOffline()) return send(res, 503, "Text-to-speech is switched off in offline mode.", "text/plain");
    const status = gradiumStatus();
    if (!status.ok) return send(res, 503, status.reason, "text/plain");
    const filled = loadVisitFilled(id, dir, req);
    if (!filled) return send(res, 404, "Visit is not filled yet.", "text/plain");
    const text = beforeYouLeaveSpeech(filled);
    try {
      const { audio } = await synthesizeSpeech(text, join(dir, ".cache", "gradium"));
      return send(res, 200, audio, "audio/wav");
    } catch (err) {
      return send(res, 503, (err as Error).message, "text/plain");
    }
  }

  const previous = existsSync(join(dir, "filled.json")) ? (JSON.parse(readFileSync(join(dir, "filled.json"), "utf8")) as Filled) : null;
  if (method === "POST" && path[2] === "fill") {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    let job = activeFills.get(id);
    if (!job) {
      lastFillNotice.delete(id);
      job = (async () => {
        try {
          const filled = await runFill(dir, previous?.overrides ?? {}, false);
          await syncVisitToClickHouse(id, dir, filled);
        } catch (e) {
          lastFillNotice.set(id, `${(e as Error).message} Your files are saved. Nothing else changed.`);
        } finally {
          activeFills.delete(id);
        }
      })();
      activeFills.set(id, job);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([
      job.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 15_000);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (!finished) {
      return redirect(res, `/visits/${id}?filling=1`);
    }
    const errNotice = lastFillNotice.get(id);
    if (errNotice) {
      lastFillNotice.delete(id);
      return redirect(res, `/visits/${id}?notice=${encodeURIComponent(errNotice)}`);
    }
    return redirect(res, `/visits/${id}`);
  }
  if (method === "POST" && path[2] === "correct") {
    if (isDemo()) return denyDemo(req, res);
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const item = form.get("item") ?? "";
    if (!previous || !(item in previous.items)) return redirect(res, `/visits/${id}?notice=${encodeURIComponent("That item is not in this checklist. Nothing was changed.")}`);
    const values = form.getAll("value");
    const value = form.get("kind") === "Checkbox" ? values : values[0] ?? "";
    const phrase = form.get("phrase")?.trim();
    const prevItem = previous.items[item];

    logLedgerEvent({
      type: "human_correction",
      visitId: id,
      itemId: item,
      label: prevItem.title,
      fromStatus: prevItem.status,
      fromValue: prevItem.value,
      toValue: value,
      phrase: phrase || "",
      ts: new Date().toISOString()
    });

    if (phrase && value && typeof value === "string") {
      learnMapping({
        itemId: item,
        label: prevItem.title,
        phrase,
        option: value,
        visitId: id,
        evidenceQuote: `Learned from correction on ${id} (${new Date().toISOString()})`
      });
    }

    await runFill(dir, { ...previous.overrides, [item]: value }, true);
    return redirect(res, `/visits/${id}#${encodeURIComponent(item)}`);
  }
  return send(res, 405, "That action is not available here.", "text/plain");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (isDemo()) await getDemoVisits();
  createServer((req, res) => {
    handle(req, res).catch((e) => json(res, 500, { error: `${(e as Error).message}` }));
  }).listen(PORT, HOST, () => console.log([`Jagro workspace at http://${HOST}:${PORT}.`, modeLine()].filter(Boolean).join(" ")));
  if (process.env.JAGRO_WATCHDOG === "1") {
    let failures = 0;
    const probeHost = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`http://${probeHost}:${PORT}/healthz`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) { failures = 0; return; }
      } catch {}
      failures += 1;
      if (failures >= 2) {
        console.error("Watchdog health check failed twice. Exiting for container restart.");
        process.exit(1);
      }
    }, 30_000);
    timer.unref();
  }
}
