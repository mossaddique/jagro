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
import { isGeneralContainedInSpecific, reconcile } from "../../pipeline/src/reconcile.ts";
import type { Score } from "../../pipeline/src/score.ts";
import { applyVerifyChecks, perceive, readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Checklist, Evidence, Filled, FilledItem, Flag, Item, Part } from "../../pipeline/src/types.ts";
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
  videoFrameLabelFromFilename,
  vonageStatus,
  vonageSmsStatus,
} from "../../providers/src/index.ts";
import { drawnState, WORDMARK } from "./brand.ts";
import { applyBrowserState, buildBrowserStateCookie, findVisitDir, isBrowserState, listAvailableVisitDirs, readBrowserStateMap, resolveBaseFilled } from "./browser-state.ts";
import { beforeYouLeave, dashboardHtml, designHtml, displayItemTitle, homeHtml, isOfficeOnlyItem, isOpen, itemSeriousnessRank, summarize, type VisitRecord } from "./dashboard.ts";
import {
  getMapsRuntimeConfig,
  readVisitLocation,
  renderLocationPanelHtml,
  renderLocationScript,
  renderVisitAddressChecklistHtml,
  renderVisitAddressHeaderHtml,
  writeVisitAddress,
  type MapsRuntimeConfig,
} from "./location-intake.ts";
import { renderQrSvg } from "./qr.ts";
import { renderNewVisitGuidedActionHtml, renderNewVisitGuidedScript, renderVisitGuidedCaptureLinkHtml } from "./guided-capture.ts";
import { PUBLIC_ROUTES, runRoutes, WORKSPACE_ROUTES, type RouteContext } from "./routes.ts";
import { getUpstreamUrl, tryProxyToUpstream } from "./upstream-proxy.ts";
import "./upload-links.ts";
import { renderVideoIntakeControlsHtml, renderVideoIntakeScript } from "./video-intake.ts";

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

function readBody(
  req: IncomingMessage,
  maxBytes = MAX_UPLOAD,
  tooLargeMessage = "That file is larger than 10 MB. Nothing was saved.",
): Promise<Buffer> {
  const hardAbort = Math.max(MAX_HARD_ABORT, maxBytes + 7 * 1024 * 1024);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > hardAbort) {
        overflow = true;
        chunks.length = 0;
        reject(new Error(tooLargeMessage));
        req.destroy();
        return;
      }
      if (size > maxBytes) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (overflow) reject(new Error(tooLargeMessage));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

export function page(title: string, body: string, here = ""): string {
  // The stylesheets are inlined, so the font path in tokens.css is made absolute for this server.
  const tokens = readFileSync(join(ROOT, "design", "tokens.css"), "utf8").replace('url("fonts/', 'url("/design/fonts/');
  const link = (href: string, label: string, active = href === here) => `<a href="${href}"${active ? ' aria-current="page"' : ""}>${label}</a>`;
  const components = readFileSync(join(ROOT, "design", "components.css"), "utf8");
  return `<!doctype html><html lang="en"${OUTFIT ? ' data-type="outfit"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>
${tokens}
${components}
</style></head><body><header><div><a class="brand" href="/" aria-label="Jagro">${WORDMARK}</a><nav aria-label="Main">${link("/", "Visits", here === "/" || here === "/visits" || here === "/new")}${link("/open-causes", "Insights", here === "/open-causes")}${link("/results", "How we test", here === "/results")}</nav></div></header><main>${body}
<footer><span>Jagro flags what should be looked at. A qualified person decides.</span><a href="/login">Office sign-in</a></footer></main></body></html>`;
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
    `<h1>Office sign-in</h1>
<p class="muted">Enter your phone number to receive a 6-digit verification code by SMS.</p>
<p class="reason">This demo account only delivers codes to its registered number.</p>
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
<p class="reason">This demo account only delivers codes to its registered number.</p>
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

function sanitizeTab(raw: string | null | undefined): "open" | "checklist" | "risks" {
  return raw === "checklist" || raw === "risks" || raw === "open" ? raw : "open";
}

function visitsPage(notice = "", req?: IncomingMessage): string {
  const visits = loadAll(req).filter((v) => !isInternalEphemeralVisit(v.id));
  const modeNote = modeLine();
  const body = `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}${homeHtml(visits, modeNote, isDemo())}`;
  return page("Jagro visits", body, "/");
}

function newVisitPage(mapsCfg?: MapsRuntimeConfig): string {
  const templates = getAvailableChecklistTemplates();
  const defaultTemplate = templates[0];
  const defaultName = defaultTemplate?.name ?? "Site visit checklist";
  const selectHtml = templates.length
    ? `<div class="field"><label for="template">Choose checklist</label><select id="template" name="template">${templates.map((t, idx) => `<option value="${esc(t.id)}"${idx === 0 ? " selected" : ""}>${esc(t.name)}</option>`).join("")}<option value="__custom__">Upload custom checklist file...</option></select></div><div class="field" id="custom-field" hidden><label for="checklist">Checklist file</label><input type="file" id="checklist" accept=".json,application/json"></div>`
    : `<div class="field"><label for="checklist">Checklist file</label><input type="file" id="checklist" accept=".json,application/json" required></div>`;

  return page("New visit", `<h1>New visit</h1>
<form id="new-visit-form">
  ${renderLocationPanelHtml(mapsCfg)}
  <div class="panel">
    <div class="step-row"><span class="step-num">1</span><h2>Add the photos from the visit</h2></div>
    <label for="photos" class="drop-zone" id="photo-drop">Drop photos here, or click to add photos</label>
    <input type="file" id="photos" accept="image/*" multiple class="sr-only">
    <p class="reason" id="photo-count" role="status">No photos added yet.</p>
    <div class="thumbs" id="photo-thumbs"></div>
    ${renderNewVisitGuidedActionHtml()}
    ${renderVideoIntakeControlsHtml()}
  </div>

  <div class="panel">
    <div class="step-row"><span class="step-num">2</span><h2>Add the conversation</h2></div>
    <p class="muted">Record audio, upload a recording or transcript file, or paste the text.</p>
    <div class="row" style="margin-bottom:var(--space-2);align-items:center">
      <button type="button" id="record-btn">Record</button>
      <button type="button" id="stop-record-btn" hidden>Stop</button>
      <span id="record-timer" class="muted" hidden>0:00</span>
      <label for="audio-upload" class="button" style="margin-bottom:0">Upload a recording</label>
      <input type="file" id="audio-upload" accept=".m4a,.mp3,.wav,.webm,audio/mp4,audio/x-m4a,audio/mpeg,audio/mp3,audio/wav,audio/webm" class="sr-only">
      <label for="transcript" class="button" style="margin-bottom:0">Upload transcript file</label>
      <input type="file" id="transcript" accept=".json,.txt,application/json,text/plain" class="sr-only">
      <span id="transcript-file-name" class="muted" role="status"></span>
    </div>
    <p class="reason" id="audio-status" role="status"></p>
    <div class="field" style="margin-bottom:0">
      <label for="transcript-text" class="sr-only">Conversation text</label>
      <textarea id="transcript-text" rows="4" style="width:100%" placeholder="Paste the conversation text here..."></textarea>
    </div>
  </div>

  <div class="panel">
    <div class="step-row"><span class="step-num">3</span><h2>Fill checklist</h2></div>
    <p class="muted" style="margin-bottom:var(--space-2)">Checklist: <strong id="selected-checklist-name">${esc(defaultName)}</strong> <button type="button" class="link-btn" id="change-checklist-btn">Change checklist</button></p>
    <div id="checklist-picker" hidden>${selectHtml}</div>
    <button class="primary" type="submit" id="fill-btn">Fill checklist</button>
    <p class="reason" id="msg" role="status"></p>
    <div id="fill-progress" hidden style="margin-top:var(--space-2)">
      <p><strong id="progress-line">Reading photos</strong></p>
      <p class="reason" id="progress-sub">This stays open until your checklist is ready.</p>
    </div>
  </div>
</form>
<script>
const pickedFiles = [];
const dropZone = document.getElementById("photo-drop");
const photoInput = document.getElementById("photos");
const thumbsEl = document.getElementById("photo-thumbs");
const countEl = document.getElementById("photo-count");
const msgEl = document.getElementById("msg");
${renderLocationScript(mapsCfg)}

function renderThumbs() {
  thumbsEl.innerHTML = "";
  for (const file of pickedFiles) {
    const img = document.createElement("img");
    img.src = URL.createObjectURL(file);
    img.alt = "Uploaded site photo";
    img.onload = () => URL.revokeObjectURL(img.src);
    thumbsEl.appendChild(img);
  }
  countEl.textContent = pickedFiles.length
    ? pickedFiles.length + (pickedFiles.length === 1 ? " photo added." : " photos added.")
    : "No photos added yet.";
}

function addFiles(fileList) {
  msgEl.textContent = "";
  for (const file of fileList) {
    if (pickedFiles.length >= 15) { msgEl.textContent = "A visit can hold at most 15 photos."; break; }
    if (file.size > 10 * 1024 * 1024) { msgEl.textContent = file.name + " is larger than 10 MB."; continue; }
    if (!pickedFiles.some((f) => f.name === file.name && f.size === file.size)) pickedFiles.push(file);
  }
  renderThumbs();
}

photoInput.addEventListener("change", (e) => addFiles(e.target.files || []));
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("drag-over"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("drag-over");
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});

const transcriptInput = document.getElementById("transcript");
const transcriptNameEl = document.getElementById("transcript-file-name");
const transcriptTextEl = document.getElementById("transcript-text");
const recordBtn = document.getElementById("record-btn");
const stopRecordBtn = document.getElementById("stop-record-btn");
const recordTimerEl = document.getElementById("record-timer");
const audioUploadInput = document.getElementById("audio-upload");
const audioStatusEl = document.getElementById("audio-status");
let loadedTranscriptText = "";
transcriptInput.addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  loadedTranscriptText = await file.text();
  transcriptNameEl.textContent = file.name;
});

function guessAudioMime(filename) {
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  return "audio/webm";
}

function extForMime(mime) {
  const base = String(mime || "").split(";")[0].trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/aac") return ".m4a";
  if (base === "audio/mpeg" || base === "audio/mp3") return ".mp3";
  if (base === "audio/wav" || base === "audio/x-wav" || base === "audio/wave") return ".wav";
  if (base === "audio/ogg") return ".ogg";
  return ".webm";
}

async function uploadAndTranscribe(blobOrFile, filename, mime) {
  if (!blobOrFile || blobOrFile.size === 0) {
    audioStatusEl.textContent = "Recording is empty. Nothing was sent.";
    return;
  }
  if (blobOrFile.size > 25 * 1024 * 1024) {
    audioStatusEl.textContent = "Recording is larger than 25 MB. Nothing was sent.";
    return;
  }
  audioStatusEl.textContent = "Transcribing your recording";
  recordBtn.disabled = true;
  audioUploadInput.disabled = true;
  try {
    const qs = "?filename=" + encodeURIComponent(filename);
    const target = location.hostname.endsWith(".vercel.app") ? "/upload-proxy/transcribe" + qs : "/transcribe" + qs;
    const headers = mime ? { "content-type": mime } : {};
    const res = await fetch(target, { method: "POST", headers, body: blobOrFile });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      audioStatusEl.textContent = data.error || "Could not transcribe the recording.";
      return;
    }
    const returnedText = String(data.text || "").trim();
    if (returnedText) {
      const existing = transcriptTextEl.value.trim();
      transcriptTextEl.value = existing ? existing + "\\n" + returnedText : returnedText;
      audioStatusEl.textContent = "Transcript added. You can edit it below.";
    } else {
      audioStatusEl.textContent = "No speech was heard in the recording.";
    }
  } catch {
    audioStatusEl.textContent = "Could not reach the transcription service.";
  } finally {
    recordBtn.disabled = false;
    audioUploadInput.disabled = false;
  }
}

let activeRecorder = null;
let activeStream = null;
let recordIntervalId = null;

function formatElapsed(ms) {
  const sec = Math.floor(ms / 1000);
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

recordBtn.addEventListener("click", async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
    audioStatusEl.textContent = "Recording is not supported in this browser. Upload a recording instead.";
    return;
  }
  audioStatusEl.textContent = "";
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    audioStatusEl.textContent = "Microphone access was denied or unavailable.";
    return;
  }
  const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
  let chosenMime = "";
  if (typeof MediaRecorder.isTypeSupported === "function") {
    for (const cand of mimeCandidates) {
      if (MediaRecorder.isTypeSupported(cand)) { chosenMime = cand; break; }
    }
  }
  const chunks = [];
  const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
  activeRecorder = recorder;
  activeStream = stream;
  recorder.addEventListener("dataavailable", (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  });
  recorder.addEventListener("stop", async () => {
    if (recordIntervalId) { clearInterval(recordIntervalId); recordIntervalId = null; }
    if (activeStream) {
      for (const track of activeStream.getTracks()) track.stop();
      activeStream = null;
    }
    activeRecorder = null;
    stopRecordBtn.hidden = true;
    recordTimerEl.hidden = true;
    const actualMime = recorder.mimeType || chosenMime || "audio/webm";
    const blob = new Blob(chunks, { type: actualMime });
    await uploadAndTranscribe(blob, "recording" + extForMime(actualMime), actualMime);
  });
  const startedAt = Date.now();
  recordTimerEl.textContent = "0:00";
  recordTimerEl.hidden = false;
  stopRecordBtn.hidden = false;
  recordBtn.disabled = true;
  recordIntervalId = setInterval(() => {
    recordTimerEl.textContent = formatElapsed(Date.now() - startedAt);
  }, 250);
  recorder.start(1000);
});

stopRecordBtn.addEventListener("click", () => {
  if (activeRecorder && activeRecorder.state !== "inactive") {
    activeRecorder.stop();
  }
});

audioUploadInput.addEventListener("change", async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) {
    audioStatusEl.textContent = "Recording is larger than 25 MB. Nothing was sent.";
    audioUploadInput.value = "";
    return;
  }
  const mime = file.type || guessAudioMime(file.name);
  await uploadAndTranscribe(file, file.name, mime);
  audioUploadInput.value = "";
});
${renderVideoIntakeScript()}
${renderNewVisitGuidedScript()}

const changeBtn = document.getElementById("change-checklist-btn");
const pickerEl = document.getElementById("checklist-picker");
const selEl = document.getElementById("template");
const customField = document.getElementById("custom-field");
const selectedNameEl = document.getElementById("selected-checklist-name");
if (changeBtn && pickerEl) {
  changeBtn.addEventListener("click", () => { pickerEl.hidden = !pickerEl.hidden; });
}
if (selEl) {
  selEl.addEventListener("change", () => {
    if (customField) customField.hidden = selEl.value !== "__custom__";
    const opt = selEl.options[selEl.selectedIndex];
    if (opt && selectedNameEl) selectedNameEl.textContent = opt.textContent || "Checklist";
  });
}

function buildTranscriptPayload(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && Array.isArray(parsed.segments)) return parsed;
  } catch {}
  const lines = trimmed.split(/\\r?\\n+/).map((s) => s.trim()).filter(Boolean);
  const segments = lines.map((line, idx) => {
    const tm = line.match(/^\\[(\\d+):(\\d{2})\\]\\s*([A-Za-z][A-Za-z0-9 ]{0,24}):\\s*(.+)$/);
    if (tm) {
      return { timeSeconds: Number(tm[1]) * 60 + Number(tm[2]), speaker: tm[3].trim(), text: tm[4].trim() };
    }
    const m = line.match(/^([A-Za-z][A-Za-z0-9 ]{1,24}):\\s*(.+)$/);
    return m
      ? { timeSeconds: (idx + 1) * 8, speaker: m[1].trim(), text: m[2].trim() }
      : { timeSeconds: (idx + 1) * 8, speaker: idx % 2 === 0 ? "Consultant" : "Homeowner", text: line };
  });
  return { meetingName: "Site visit", segments };
}

document.getElementById("new-visit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  msgEl.textContent = "";
  const fillBtn = document.getElementById("fill-btn");
  const progressBox = document.getElementById("fill-progress");
  const progressLine = document.getElementById("progress-line");
  const progressSub = document.getElementById("progress-sub");

  const tVal = selEl ? selEl.value : "__custom__";
  let checklistBody = "";
  if (tVal === "__custom__") {
    const cFile = document.getElementById("checklist").files[0];
    if (!cFile) { msgEl.textContent = "Choose a checklist file."; return; }
    checklistBody = await cFile.text();
  }

  fillBtn.disabled = true;
  progressBox.hidden = false;
  const photoWord = pickedFiles.length === 1 ? "1 photo" : pickedFiles.length + " photos";
  progressLine.textContent = pickedFiles.length ? "Reading " + photoWord : "Starting visit";
  progressSub.textContent = "Setting up your checklist.";

  const now = new Date();
  const baseSlug = "visit-" + now.toISOString().slice(5, 19).replace(/[^0-9]/g, "").slice(0, 10);
  let visitId = baseSlug;
  for (let attempt = 0; attempt < 4; attempt++) {
    const tryId = attempt === 0 ? baseSlug : baseSlug + "-" + attempt;
    const createUrl = "/visits?name=" + encodeURIComponent(tryId) + (tVal !== "__custom__" ? "&template=" + encodeURIComponent(tVal) : "");
    const res = await fetch(createUrl, { method: "POST", body: checklistBody || undefined });
    if (res.status === 409) continue;
    const out = await res.json();
    if (!res.ok) {
      msgEl.textContent = out.error || "Could not create the visit.";
      fillBtn.disabled = false;
      progressBox.hidden = true;
      return;
    }
    visitId = out.id;
    break;
  }
  await releaseWalkthroughVideoSession();
  await saveVisitLocation(visitId);

  for (let idx = 0; idx < pickedFiles.length; idx++) {
    const rawFile = pickedFiles[idx];
    const prepared = typeof jagroPrepareAndInspectPhoto === "function" ? await jagroPrepareAndInspectPhoto(rawFile, rawFile.name) : { blob: rawFile, filename: rawFile.name };
    progressLine.textContent = "Reading " + photoWord;
    progressSub.textContent = "Uploading photo " + (idx + 1) + " of " + pickedFiles.length + ".";
    let target = "/visits/" + encodeURIComponent(visitId) + "/photos/" + encodeURIComponent(prepared.filename);
    if (location.hostname.endsWith(".vercel.app") && prepared.blob.size > 4 * 1024 * 1024) target = "/upload-proxy" + target;
    const putRes = await fetch(target, { method: "PUT", body: prepared.blob });
    if (!putRes.ok) {
      const err = await putRes.json().catch(() => ({}));
      msgEl.textContent = err.error || "Could not save photo.";
      fillBtn.disabled = false;
      return;
    }
  }

  const rawTranscript = transcriptTextEl.value.trim() || loadedTranscriptText;
  const transcriptPayload = buildTranscriptPayload(rawTranscript);
  if (transcriptPayload) {
    progressLine.textContent = "Reading the conversation";
    progressSub.textContent = "Saving the conversation for the checklist.";
    const trRes = await fetch("/visits/" + encodeURIComponent(visitId) + "/transcript", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(transcriptPayload),
    });
    if (!trRes.ok) {
      const err = await trRes.json().catch(() => ({}));
      msgEl.textContent = err.error || "Could not save the conversation.";
      fillBtn.disabled = false;
      return;
    }
  }

  progressLine.textContent = "Reading " + photoWord;
  progressSub.textContent = "Checking photos and conversation against your checklist.";
  await fetch("/visits/" + encodeURIComponent(visitId) + "/fill", { method: "POST", redirect: "manual" });

  const stages = [
    pickedFiles.length ? "Reading " + photoWord : "Reading the checklist",
    "Reading the conversation",
    "Checking every answer against its evidence",
  ];
  for (let i = 0; i < 60; i++) {
    progressLine.textContent = stages[Math.min(stages.length - 1, Math.floor(i / 2))];
    const poll = await fetch("/visits/" + encodeURIComponent(visitId) + "/filled.json");
    if (poll.status === 200) {
      location.href = "/visits/" + encodeURIComponent(visitId);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  location.href = "/visits/" + encodeURIComponent(visitId);
});
</script>`, "/new");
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
    : `<span class="reason"></span>`;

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
<p class="muted">Photos grouped by upload slot. Move photos between slots without re-checking.</p>
<h2>Slots</h2>
<div class="slots-grid">${slotCards}</div>
<h2>Unusable photos</h2>
<p class="muted">Photos that failed quality checks. You may override and move them into a slot if needed.</p>
${unusableList}
${unplacedSection}`, "/visits");
}

function cleanUserText(s: string): string {
  return s
    .replace(/\bperceiving\b/gi, "reading photos")
    .replace(/\bperceive\b/gi, "photo check")
    .replace(/\blisten\b/gi, "conversation check")
    .replace(/\breconcile\b/gi, "matching")
    .replace(/\bverify\b/gi, "evidence check")
    .replace(/\bmap_template\b|\bmapping\b/gi, "checklist matching");
}

function evidenceHtml(e: Evidence, id: string, dir: string): string {
  if (e.type === "photo") {
    const videoLabel = videoFrameLabelFromFilename(e.ref);
    if (!existsSync(join(dir, "photos", safeName(e.ref)))) return `<li class="ev"><span>${esc(videoLabel ?? "Checked from visit photo")}</span></li>`;
    const label = videoLabel ?? "Visit photo";
    return `<li class="ev"><a href="/visits/${esc(id)}/photos/${esc(e.ref)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(e.ref)}" alt="${esc(label)}" loading="lazy"></a><span>${esc(label)}</span></li>`;
  }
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
    const available = photoEv.filter((p) => p.exists);
    if (available.length === 1) {
      const p = available[0];
      const videoLabel = videoFrameLabelFromFilename(p.ref);
      items.push(`<li class="ev"><a href="/visits/${esc(id)}/photos/${esc(p.ref)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(p.ref)}" alt="${esc(videoLabel ?? "Visit photo")}" loading="lazy"></a>${videoLabel ? `<span>${esc(videoLabel)}</span>` : ""}</li>`);
    } else if (available.length > 1) {
      const thumbs = available.map((p) => {
        const videoLabel = videoFrameLabelFromFilename(p.ref);
        return `<a href="/visits/${esc(id)}/photos/${esc(p.ref)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(p.ref)}" alt="${esc(videoLabel ?? "Visit photo")}" loading="lazy"></a>`;
      }).join("");
      const videoLabels = Array.from(new Set(available.map((p) => videoFrameLabelFromFilename(p.ref)).filter((l): l is string => Boolean(l))));
      items.push(`<li class="ev"><div class="thumbs">${thumbs}</div>${videoLabels.length ? `<span>${esc(videoLabels.join(", "))}</span>` : ""}</li>`);
    } else {
      const videoLabel = photoEv.map((p) => videoFrameLabelFromFilename(p.ref)).find(Boolean);
      items.push(`<li class="ev"><span>${esc(videoLabel ?? "Checked from visit photo")}</span></li>`);
    }
  }

  for (const e of otherEv) {
    items.push(evidenceHtml(e, id, dir));
  }

  return items.length ? `<ul>${items.join("")}</ul>` : `<span class="muted">No evidence yet</span>`;
}

function fixForm(id: string, itemId: string, item: FilledItem, source: Item | undefined, tab = "checklist"): string {
  if (item.type === "Image" || item.type === "Signature") return "";
  const parts = source?.parts ?? [];
  let control = `<input type="text" name="value" aria-label="Answer for ${esc(item.title)}" value="${esc(typeof item.value === "string" ? item.value : "")}">`;
  if (item.type === "Radio" && parts.length) {
    const hasUniqueSelection = item.status !== "conflict" && Boolean(item.partIds?.length);
    const placeholder = hasUniqueSelection ? "" : `<option value="" selected disabled>Choose an answer</option>`;
    control = `<select name="value" required aria-label="Answer for ${esc(item.title)}">${placeholder}${parts.map((p) => `<option value="${esc(p.id)}"${hasUniqueSelection && item.partIds?.includes(p.id) ? " selected" : ""}>${esc(partLabel(p))}</option>`).join("")}</select>`;
  }
  if (item.type === "Checkbox" && parts.length) control = parts.map((p) => `<label><input type="checkbox" name="value" value="${esc(p.id)}"${item.partIds?.includes(p.id) ? " checked" : ""}>${esc(partLabel(p))}</label>`).join("");
  return `<form class="fix" method="post" action="/visits/${esc(id)}/correct"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="${esc(item.type)}"><input type="hidden" name="tab" value="${esc(tab)}">${control}<button type="submit" class="primary">Save</button></form>`;
}

function parseConflictParts(item: FilledItem): {
  photoVals: string[];
  spokenVals: string[];
  photoVal: string;
  spokenVal: string;
  choices: string[];
  allSourceVals: string[];
} {
  const reason = item.reason ?? "";
  const inner = reason.match(/Sources disagree \((.*)\)\.?$/i)?.[1] ?? "";
  const photoVals: string[] = [];
  const spokenVals: string[] = [];
  for (const seg of inner.split(";")) {
    const trimmed = seg.trim();
    const pm = trimmed.match(/^photo:\s*(.+)$/i);
    if (pm && !photoVals.includes(pm[1].trim())) photoVals.push(pm[1].trim());
    const tm = trimmed.match(/^transcript:\s*(.+)$/i);
    if (tm && !spokenVals.includes(tm[1].trim())) spokenVals.push(tm[1].trim());
  }
  const photoVal = photoVals[0] ?? (item.evidence.some((e) => e.type === "photo") && typeof item.value === "string" ? item.value : "");
  const spokenVal = spokenVals[0] ?? "";
  const choices: string[] = [];
  const allSourceVals: string[] = [];
  for (const cand of [...spokenVals, ...photoVals]) {
    if (cand && !allSourceVals.includes(cand)) allSourceVals.push(cand);
  }
  for (const cand of [spokenVal, photoVal]) {
    if (cand && !choices.includes(cand)) choices.push(cand);
  }
  return { photoVals, spokenVals, photoVal, spokenVal, choices, allSourceVals };
}

function sourceMatchedParts(parts: Part[], sourceVals: string[]): Part[] {
  if (!sourceVals.length) return [];
  const out: Part[] = [];
  for (const p of parts) {
    const label = partLabel(p);
    const lNorm = label.toLowerCase().trim();
    const matchesSource = sourceVals.some((sv) => {
      const sNorm = sv.toLowerCase().trim();
      return (
        lNorm === sNorm ||
        (sNorm.length > 2 && lNorm.includes(sNorm)) ||
        (lNorm.length > 2 && sNorm.includes(lNorm)) ||
        isGeneralContainedInSpecific(sv, label) ||
        isGeneralContainedInSpecific(label, sv)
      );
    });
    if (matchesSource) out.push(p);
  }
  return out;
}

function isYesNoQuestion(item: FilledItem, source: Item | undefined): boolean {
  const parts = source?.parts ?? [];
  if (parts.length === 2) {
    const labels = parts.map((p) => partLabel(p).toLowerCase()).sort();
    if (labels[0] === "no" && labels[1] === "yes") return true;
  }
  return /^(is|does|can|has|are)\s/i.test((item.title || "").trim());
}

function openCardHtml(
  id: string,
  dir: string,
  itemId: string,
  item: FilledItem,
  filled: Filled,
  source: Item | undefined,
  checklist: Checklist,
  uploadSlot: string,
  uploadLink: string,
  req: IncomingMessage | undefined,
  office: boolean,
): string {
  const title = displayItemTitle(itemId, filled);
  const cardCls = office ? "open-card office-card" : "open-card";

  if (item.type === "Image") {
    const parts = source?.parts ?? [];
    const slots = item.slots ?? {};
    const targetPart = parts.find((p) => (p as { required?: boolean }).required !== false && !(slots[p.id]?.length))
      ?? parts.find((p) => !(slots[p.id]?.length))
      ?? parts[0];
    const partId = targetPart?.id ?? "default";
    const slotId = `${itemId}:${partId}`;
    const slotLabel = targetPart ? partLabel(targetPart) : title;
    const isUnreadable = Boolean(item.reason && /no meter number|readable|blur|unusable/i.test(item.reason));
    const why = isUnreadable
      ? "The attached photo is not readable yet. Take a clear photo or ask the homeowner."
      : `Needed: ${slotLabel}.`;
    const badge = office
      ? `<span class="state mild">Document</span>`
      : isUnreadable
        ? `<span class="state mild">Check</span>`
        : `<span class="state severe">Photo</span>`;

    const matchesLink = Boolean(uploadLink && uploadLink.startsWith("/u/")) && (!uploadSlot || uploadSlot === slotId || uploadSlot.startsWith(`${itemId}:`));
    const fullUrl = matchesLink && req ? `${requestOrigin(req)}${uploadLink}` : "";
    const linkPanel = fullUrl
      ? `<div class="panel" style="margin-top:var(--space-2);margin-bottom:0" aria-label="One-time homeowner upload link"><div class="row" style="justify-content:space-between;align-items:center;gap:var(--space-2);flex-wrap:wrap"><div style="flex:1 1 16rem;min-width:0"><p style="font-weight:700">Homeowner upload link (valid once for 24 hours)</p><div class="row" style="gap:var(--space-1);flex-wrap:wrap;align-items:center"><input type="text" id="upload-link-url" readonly value="${esc(fullUrl)}" aria-label="One-time upload link URL" style="flex:1 1 12rem;min-width:0"><button type="button" id="copy-upload-link">Copy link</button><a class="button" href="${esc(uploadLink)}" target="_blank" rel="noopener">Open upload link</a><span id="copy-upload-msg" class="muted" role="status"></span></div></div><div style="flex:0 0 auto">${renderQrSvg(fullUrl)}</div></div></div>`
      : "";

    return `<div class="${cardCls}" id="${esc(itemId)}">
      <div class="row" style="justify-content:space-between;align-items:center">${badge}</div>
      <h3>${esc(title)}</h3>
      <p class="muted">${esc(why)}</p>
      <div class="row" style="gap:var(--space-1)">
        <label class="button primary" for="slot-up-${esc(itemId)}">Add photo</label>
        <input type="file" id="slot-up-${esc(itemId)}" class="slot-photo-upload sr-only" data-slot="${esc(slotId)}" accept="image/*">
        ${renderVisitGuidedCaptureLinkHtml(id, slotId)}
        <form method="post" action="/visits/${esc(id)}/slots/${encodeURIComponent(slotId)}/link" style="display:inline"><button type="submit">Send link to homeowner</button></form>
      </div>
      ${linkPanel}
    </div>`;
  }

  if (item.status === "conflict") {
    const { photoVals, spokenVals, photoVal, spokenVal, choices, allSourceVals } = parseConflictParts(item);
    const photoRefs = item.evidence
      .filter((e): e is Extract<Evidence, { type: "photo" }> => e.type === "photo")
      .map((e) => e.ref)
      .filter((ref, idx, arr) => arr.indexOf(ref) === idx && existsSync(join(dir, "photos", safeName(ref))));
    const quoteEvs = item.evidence.filter((e): e is Extract<Evidence, { type: "transcript" }> => e.type === "transcript");

    const sourcePanels: string[] = [];
    if (photoRefs.length > 0 || photoVal) {
      if (photoRefs.length >= 2 && quoteEvs.length === 0 && !spokenVal) {
        photoRefs.slice(0, 3).forEach((ref, i) => {
          const valLine = photoVals[i] ? `<strong>${esc(photoVals[i])}</strong>` : "";
          const videoLabel = videoFrameLabelFromFilename(ref);
          sourcePanels.push(`<div class="conflict-source"><strong>${esc(videoLabel ?? `From photo ${i + 1}`)}</strong>${valLine}<div class="thumbs"><a href="/visits/${esc(id)}/photos/${esc(ref)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(ref)}" alt="${esc(videoLabel ?? title)}" loading="lazy"></a></div></div>`);
        });
      } else {
        const videoLabels = Array.from(new Set(photoRefs.slice(0, 3).map((ref) => videoFrameLabelFromFilename(ref)).filter((l): l is string => Boolean(l))));
        const heading = videoLabels.length === 1 && photoRefs.length === 1 ? videoLabels[0] : "From the photos";
        const extraLabels = videoLabels.length > 0 && !(videoLabels.length === 1 && photoRefs.length === 1) ? `<span class="reason">${esc(videoLabels.join(", "))}</span>` : "";
        const thumbs = photoRefs.length > 0
          ? `<div class="thumbs">${photoRefs.slice(0, 3).map((ref) => `<a href="/visits/${esc(id)}/photos/${esc(ref)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(ref)}" alt="${esc(videoFrameLabelFromFilename(ref) ?? title)}" loading="lazy"></a>`).join("")}</div>`
          : "";
        sourcePanels.push(`<div class="conflict-source"><strong>${esc(heading)}</strong>${photoVal ? `<strong>${esc(photoVal)}</strong>` : ""}${thumbs}${extraLabels}</div>`);
      }
    }
    if (quoteEvs.length > 0 || spokenVal) {
      const quoteHtml = quoteEvs.length > 0
        ? quoteEvs.map((q) => `<span>Said at ${Math.floor(q.timeSeconds / 60)}:${String(Math.floor(q.timeSeconds % 60)).padStart(2, "0")}: "${esc(q.quote)}"</span>`).join("")
        : "";
      sourcePanels.push(`<div class="conflict-source"><strong>From the conversation</strong>${spokenVal ? `<strong>${esc(spokenVal)}</strong>` : ""}${quoteHtml}</div>`);
    }

    let actionButtons = "";
    const parts = source?.parts ?? [];
    if (item.type === "Radio" && parts.length) {
      const matched = sourceMatchedParts(parts, allSourceVals);
      if (matched.length > 0) {
        actionButtons = matched.map((p) => `<form method="post" action="/visits/${esc(id)}/correct" style="display:inline"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="Radio"><input type="hidden" name="tab" value="open"><input type="hidden" name="value" value="${esc(p.id)}"><button type="submit">${esc(partLabel(p))}</button></form>`).join("")
          + ` <button type="button" class="link-btn row-change-btn" data-target="open-edit-${esc(itemId)}">Other</button><div id="open-edit-${esc(itemId)}" class="row-edit" hidden>${fixForm(id, itemId, item, source, "open")}</div>`;
      } else {
        actionButtons = fixForm(id, itemId, item, source, "open");
      }
    } else if (choices.length) {
      actionButtons = choices.map((c) => `<form method="post" action="/visits/${esc(id)}/correct" style="display:inline"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="${esc(item.type)}"><input type="hidden" name="tab" value="open"><input type="hidden" name="value" value="${esc(c)}"><button type="submit">${esc(c)}</button></form>`).join("")
        + ` <button type="button" class="link-btn row-change-btn" data-target="open-edit-${esc(itemId)}">Other</button><div id="open-edit-${esc(itemId)}" class="row-edit" hidden>${fixForm(id, itemId, item, source, "open")}</div>`;
    } else {
      actionButtons = fixForm(id, itemId, item, source, "open");
    }

    return `<div class="${cardCls}" id="${esc(itemId)}">
      <div class="row" style="justify-content:space-between;align-items:center"><span class="state mild">Sources disagree</span></div>
      <h3>${esc(title)}</h3>
      <p class="muted">The sources disagree. Choose the answer to keep.</p>
      ${sourcePanels.length ? `<div class="conflict-grid">${sourcePanels.join("")}</div>` : ""}
      <div class="row" style="gap:var(--space-1)">${actionButtons}</div>
    </div>`;
  }

  if (item.status === "needs human") {
    const proposedDisplay = item.value === null || (Array.isArray(item.value) && !item.value.length)
      ? ""
      : Array.isArray(item.value) ? item.value.join(", ") : String(item.value);
    let confirmForm = "";
    if (proposedDisplay) {
      const hiddenVals = item.type === "Radio" && item.partIds?.[0]
        ? `<input type="hidden" name="value" value="${esc(item.partIds[0])}">`
        : item.type === "Checkbox" && item.partIds?.length
          ? item.partIds.map((pid) => `<input type="hidden" name="value" value="${esc(pid)}">`).join("")
          : `<input type="hidden" name="value" value="${esc(proposedDisplay)}">`;
      confirmForm = `<form method="post" action="/visits/${esc(id)}/correct" style="display:inline"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="${esc(item.type)}"><input type="hidden" name="tab" value="open">${hiddenVals}<button type="submit" class="primary">Confirm</button></form>`;
    }
    const reasonText = item.reason ? cleanUserText(item.reason) : "Not sure from the sources.";
    const badge = isYesNoQuestion(item, source) ? `<span class="state mild">Ask</span>` : `<span class="state mild">Not sure</span>`;
    return `<div class="${cardCls}" id="${esc(itemId)}">
      <div class="row" style="justify-content:space-between;align-items:center">${badge}</div>
      <h3>${esc(title)}</h3>
      <p class="muted">${esc(reasonText)}${proposedDisplay ? ` Proposed answer: ${proposedDisplay}.` : ""}</p>
      <div class="row" style="gap:var(--space-1)">
        ${confirmForm}
        <button type="button" class="${confirmForm ? "link-btn" : "button"} row-change-btn" data-target="open-edit-${esc(itemId)}">${confirmForm ? "Change" : "Add answer"}</button>
      </div>
      <div id="open-edit-${esc(itemId)}" class="row-edit" ${confirmForm ? "hidden" : ""}>${fixForm(id, itemId, item, source, "open")}</div>
    </div>`;
  }

  // Missing non-Image answer
  const parts = source?.parts ?? [];
  const quickChoices = item.type === "Radio" && parts.length > 0 && parts.length <= 4
    ? parts.map((p) => `<form method="post" action="/visits/${esc(id)}/correct" style="display:inline"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="Radio"><input type="hidden" name="tab" value="open"><input type="hidden" name="value" value="${esc(p.id)}"><button type="submit">${esc(partLabel(p))}</button></form>`).join("")
    : fixForm(id, itemId, item, source, "open");
  return `<div class="${cardCls}" id="${esc(itemId)}">
    <div class="row" style="justify-content:space-between;align-items:center"><span class="state mild">Ask</span></div>
    <h3>${esc(title)}</h3>
    <p class="muted">Not answered yet in the photos or conversation.</p>
    <div class="row" style="gap:var(--space-1)">${quickChoices}</div>
  </div>`;
}

/** Formats a checklist section heading without repeating a leading block or prefix label. */
export function formatSectionHeading(blockName?: string, segName?: string): string {
  const b = (blockName ?? "").trim();
  const s = (segName ?? "").trim();
  const segAlreadyPrefixed = Boolean(
    s && b && (
      s.toLowerCase().startsWith(b.toLowerCase()) ||
      /^(PV|HP)\s*:/i.test(s)
    ),
  );
  const raw = s && b && s !== b && !segAlreadyPrefixed ? `${b}: ${s}` : (s || b || "Checklist");
  return raw.replace(/^([^:]+):\s*\1:\s*/i, "$1: ");
}

function checklistSectionTable(
  id: string,
  dir: string,
  checklist: Checklist,
  filled: Filled,
  source: Map<string, Item>,
): string {
  const sections: string[] = [];
  for (const block of checklist.blocks ?? []) {
    for (const seg of block.segments ?? []) {
      const segRows: string[] = [];
      for (const item of seg.items ?? []) {
        const entry = filled.items[item.id];
        if (!entry) continue;
        const label = displayItemTitle(item.id, filled);
        const isHumanDecided = entry.evidence.some((e) => e.type === "human") || Boolean(filled.overrides && item.id in filled.overrides);
        const statusWord = entry.type === "Signature"
          ? `<span class="state seen">Signature</span>`
          : isHumanDecided
            ? `<span class="state ok">Decided by a person</span>`
            : `<span class="state ${STATUS[entry.status].cls}">${STATUS[entry.status].word}</span>`;

        let answerCell = "";
        let evidenceCell = "";
        if (entry.type === "Image") {
          const parts = item.parts ?? [];
          const slots = entry.slots ?? {};
          const slotMarkup = parts.map((p) => {
            const pFiles = (slots[p.id] ?? []).filter((f) => existsSync(join(dir, "photos", safeName(f))));
            const thumbs = pFiles.length
              ? `<div class="thumbs">${pFiles.map((f) => `<a href="/visits/${esc(id)}/photos/${esc(f)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(f)}" alt="${esc(partLabel(p))}" loading="lazy"></a>`).join("")}</div>`
              : `<span class="muted">No photo</span>`;
            return `<div style="margin-bottom:.4rem"><div class="muted" style="font-size:var(--size-small)">${esc(partLabel(p))}</div>${thumbs}</div>`;
          }).join("");
          const firstPartId = parts[0]?.id ?? "default";
          answerCell = `${slotMarkup || `<span class="muted">No photos</span>`}
            <div><button type="button" class="link-btn row-change-btn" data-target="edit-${esc(item.id)}">Change</button></div>
            <div id="edit-${esc(item.id)}" class="row-edit" hidden>
              <label class="button" for="tab-b-up-${esc(item.id)}">Add photo to slot</label>
              <input type="file" id="tab-b-up-${esc(item.id)}" class="slot-photo-upload sr-only" data-slot="${esc(`${item.id}:${firstPartId}`)}" data-tab="checklist" accept="image/*">
            </div>`;
          evidenceCell = itemEvidenceHtml(entry.evidence, id, dir);
        } else if (entry.type === "Signature") {
          answerCell = `<span class="muted">Signed in person</span>`;
          evidenceCell = `<span class="muted">Consultant signature</span>`;
        } else {
          const val = entry.value === null || (Array.isArray(entry.value) && !entry.value.length)
            ? `<span class="muted">No answer</span>`
            : `<strong>${esc(Array.isArray(entry.value) ? entry.value.join(", ") : entry.value)}</strong>`;
          answerCell = `${val}
            <div><button type="button" class="link-btn row-change-btn" data-target="edit-${esc(item.id)}">Change</button></div>
            <div id="edit-${esc(item.id)}" class="row-edit" hidden>${fixForm(id, item.id, entry, source.get(item.id), "checklist")}</div>`;
          evidenceCell = itemEvidenceHtml(entry.evidence, id, dir);
        }

        segRows.push(`<tr id="${esc(item.id)}"><th scope="row">${esc(label)}</th><td>${answerCell}</td><td>${statusWord}</td><td>${evidenceCell}</td></tr>`);
      }
      if (segRows.length) {
        const heading = formatSectionHeading(block.name, seg.name);
        sections.push(`<section class="checklist-section"><h2>${esc(heading)}</h2><div class="scroll"><table><thead><tr><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead><tbody>${segRows.join("")}</tbody></table></div></section>`);
      }
    }
  }
  return sections.join("");
}

function humanStageRows(stages: Record<string, string>): string {
  const labels: Record<string, string> = {
    perceive: "Photos",
    listen: "Conversation",
    map: "Checklist matching",
    reconcile: "Answers combined",
    verify: "Evidence check",
    flag: "Risk rules",
  };
  return Object.entries(stages)
    .map(([k, v]) => `<li><strong>${esc(labels[k] ?? k)}</strong>: ${esc(cleanUserText(String(v)))}</li>`)
    .join("");
}

function visitPage(id: string, dir: string, notice = "", req?: IncomingMessage, url?: URL, mapsCfg?: MapsRuntimeConfig): string {
  if (!notice && lastFillNotice.has(id)) {
    notice = lastFillNotice.get(id)!;
    lastFillNotice.delete(id);
  }
  const isFilling = activeFills.has(id);
  const checklist = JSON.parse(readFileSync(join(dir, "checklist.json"), "utf8")) as Checklist;
  const source = new Map(checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).map((i) => [i.id, i]));
  const folder = join(dir, "photos");
  const photos = existsSync(folder) ? readdirSync(folder).filter((f) => IMAGE.test(f)).sort() : [];
  const hasTranscript = existsSync(join(dir, "transcript.json"));
  const filled = loadVisitFilled(id, dir, req);
  const visitLocation = readVisitLocation(dir, filled);
  const visitTitle = !checklist.name || checklist.name === "checklist" ? id : checklist.name;
  const modeNote = modeLine();
  const hasBaseline = existsSync(join(dir, "filled.baseline.json")) || isHostedDemo() || isBrowserState();

  if (isFilling && !filled) {
    return page(`Visit ${visitTitle}`, `<h1>${esc(visitTitle)}</h1>
${renderVisitAddressHeaderHtml(visitLocation, mapsCfg)}
<div class="panel" role="status" aria-live="polite">
  <p><strong>Filling your checklist</strong></p>
  <p>Reading ${photos.length} ${photos.length === 1 ? "photo" : "photos"}</p>
  <p>Reading the conversation</p>
  <p>Checking every answer against its evidence</p>
</div>
<script>setTimeout(() => location.reload(), 2000);</script>`, "/visits");
  }

  if (!filled) {
    return page(`Visit ${visitTitle}`, `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<h1>${esc(visitTitle)}</h1>
${renderVisitAddressHeaderHtml(visitLocation, mapsCfg)}
${modeNote ? `<p class="note">${esc(modeNote)}</p>` : ""}
<div class="panel">
  <div class="row">
    <div><label for="photos">Add photos</label><input type="file" id="photos" accept="image/*" multiple></div>
    <div><label for="transcript">${hasTranscript ? "Replace the conversation" : "Add the conversation"}</label><input type="file" id="transcript" accept=".json,.txt,application/json,text/plain"></div>
    ${renderVisitGuidedCaptureLinkHtml(id)}
    <form method="post" action="/visits/${esc(id)}/fill"><button class="primary" type="submit">Fill checklist</button></form>
  </div>
  <p class="reason" id="msg" role="status">${photos.length} photos, ${hasTranscript ? "conversation added" : "no conversation yet"}.</p>
  ${photos.length ? `<div class="thumbs">${photos.map((f) => `<a href="/visits/${esc(id)}/photos/${esc(f)}" target="_blank" rel="noopener"><img src="/visits/${esc(id)}/photos/${esc(f)}" alt="Visit photo" loading="lazy"></a>`).join("")}</div>` : ""}
</div>
<script>
const say = (t) => (document.getElementById("msg").textContent = t);
async function send(input, url) {
  if (input.id === "photos" && input.files.length > 15) { say("A visit can hold at most 15 photos. Nothing was saved."); return; }
  for (const file of input.files) {
    if (input.id === "photos" && file.size > 10 * 1024 * 1024) { say(file.name + " is larger than 10 MB. Nothing was saved."); return; }
    say("Saving " + file.name);
    let target = url(file);
    if (location.hostname.endsWith(".vercel.app") && input.id === "photos" && file.size > 4 * 1024 * 1024) target = "/upload-proxy" + target;
    const res = await fetch(target, { method: "PUT", body: file });
    if (!res.ok) { say((await res.json()).error); return; }
  }
  location.reload();
}
document.getElementById("photos").addEventListener("change", (e) => send(e.target, (f) => "/visits/${esc(id)}/photos/" + encodeURIComponent(f.name)));
document.getElementById("transcript").addEventListener("change", (e) => send(e.target, () => "/visits/${esc(id)}/transcript"));
</script>`, "/visits");
  }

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
  const openEntries = answers
    .filter(([, i]) => isOpen(i))
    .map(([k, i]) => ({ id: k, item: i, rank: itemSeriousnessRank(i, filled.flags) }))
    .sort((a, b) => a.rank - b.rank || ((a.item.status === "needs human" ? 0 : 1) - (b.item.status === "needs human" ? 0 : 1)));
  const filledCount = answers.filter(([, i]) => i.status === "filled").length;
  const openCount = openEntries.length;
  const risksCount = filled.flags.length;
  const activeTab = sanitizeTab(url?.searchParams.get("tab"));
  const uploadLink = url?.searchParams.get("upload_link") ?? "";
  const uploadSlot = url?.searchParams.get("upload_slot") ?? "";

  const cachedAloud = isHostedDemo() && findCachedSpeech(beforeYouLeaveSpeech(filled), undefined, join(dir, ".cache", "gradium")) !== null;
  const aloudBtn = !isOffline() && !isDemo() && (gradiumStatus().ok || cachedAloud)
    ? `<div><button type="button" id="read-aloud">Read aloud</button> <span id="aloud-msg" class="muted" role="status"></span><audio id="aloud-player" hidden></audio></div>`
    : "";

  const headerHtml = `<div class="visit-header">
  <div>
    <h1>${esc(visitTitle)}</h1>
    ${renderVisitAddressHeaderHtml(visitLocation, mapsCfg)}
    <p class="visit-summary" id="visit-counts">${filledCount} of ${answers.length} filled, ${openCount} still open, ${risksCount} ${risksCount === 1 ? "risk" : "risks"}</p>
  </div>
  <div class="row" style="gap:var(--space-1);align-items:center">${renderVisitGuidedCaptureLinkHtml(id)}${aloudBtn}</div>
</div>`;

  const tabBarHtml = `<div class="tabs" role="tablist" aria-label="Visit sections">
  <button type="button" role="tab" class="tab-btn" id="tab-btn-open" data-tab="open" aria-selected="${activeTab === "open"}" aria-controls="tab-open">Still open (${openCount})</button>
  <button type="button" role="tab" class="tab-btn" id="tab-btn-checklist" data-tab="checklist" aria-selected="${activeTab === "checklist"}" aria-controls="tab-checklist">Checklist</button>
  <button type="button" role="tab" class="tab-btn" id="tab-btn-risks" data-tab="risks" aria-selected="${activeTab === "risks"}" aria-controls="tab-risks">Risks (${risksCount})</button>
</div>`;

  const siteEntries = openEntries.filter((e) => !isOfficeOnlyItem(e.item, filled));
  const officeEntries = openEntries.filter((e) => isOfficeOnlyItem(e.item, filled));
  const houseCount = siteEntries.length;
  const officeCount = officeEntries.length;
  const officeTail = officeCount > 0 ? ` ${officeCount} more can wait for the office.` : "";
  const renderCard = (e: { id: string; item: FilledItem }, office: boolean) =>
    openCardHtml(id, dir, e.id, e.item, filled, source.get(e.id), checklist, uploadSlot, uploadLink, req, office);

  const houseBlock = houseCount > 0
    ? `<div class="band"><p class="can-leave-kicker" style="font-weight:700;margin:0 0 var(--space-1)">Can I leave?</p><h2>Not yet. ${houseCount} ${houseCount === 1 ? "thing" : "things"} to do before you leave.${officeTail}</h2><p style="margin-bottom:var(--space-2)">While you are at the house, deal with these before you drive away.</p>${siteEntries.map((e) => renderCard(e, false)).join("")}</div>`
    : `<div class="ready-band"><p class="can-leave-kicker" style="font-weight:700;margin:0 0 var(--space-1);color:var(--ok)">Can I leave?</p><h2>Yes. Nothing is open at the house.</h2><p>${openCount === 0 ? `Nothing left open. You can leave. ${filledCount} of ${answers.length} answers filled, each with its evidence.` : `${filledCount} of ${answers.length} answers filled. ${officeCount} more can wait for the office below.`}</p><button type="button" class="primary" data-switch-tab="checklist">Review the checklist</button></div>`;
  const officeBlock = officeEntries.length
    ? `<h2>For the office</h2><p class="muted" style="margin-bottom:var(--space-2)">Paperwork and registration items that do not need a return trip.</p>${officeEntries.map((e) => renderCard(e, true)).join("")}`
    : "";
  const tabAHtml = `${houseBlock}${officeBlock}`;

  const resetBtn = hasBaseline
    ? `<form method="post" action="/visits/${esc(id)}/reset" style="margin-top:var(--space-2)"><button type="submit">Reset demo visit</button></form>`
    : "";
  const techDetailsHtml = `<details class="tech-details">
  <summary>Technical details</summary>
  <div class="panel" style="margin-top:var(--space-2);margin-bottom:0">
    <ul>${humanStageRows(filled.stages)}</ul>
    <p class="reason">Outside calls in the last run: ${filled.usage.model_calls} model, ${filled.usage.search_calls} search. <a href="/visits/${esc(id)}/filled.json">Download filled checklist</a></p>
    ${resetBtn}
  </div>
</details>`;

  const tabBHtml = `${renderVisitAddressChecklistHtml(visitLocation)}<div class="row" style="margin-bottom:var(--space-2)">${renderVisitGuidedCaptureLinkHtml(id)}</div>${checklistSectionTable(id, dir, checklist, filled, source)}${techDetailsHtml}`;

  const flagItems = filled.flags.map((f, idx) => {
    const isSeen = Boolean(filled.seenFlags?.includes(f.rule) || filled.seenFlags?.includes(idx) || filled.seenFlags?.includes(String(idx)));
    const seenStatus = isSeen
      ? `<span class="state seen">Seen</span>`
      : `<form method="post" action="/visits/${esc(id)}/flags/seen" style="display:inline"><input type="hidden" name="rule" value="${esc(f.rule)}"><input type="hidden" name="index" value="${idx}"><input type="hidden" name="tab" value="risks"><button type="submit">Mark as seen</button></form>`;
    const sourceLink = f.source ? (/^https?:\/\//.test(f.source) ? `<a href="${esc(f.source)}" target="_blank" rel="noopener noreferrer">${esc(f.source)}</a>` : esc(f.source)) : "";
    return `<li><span class="state ${f.level === "high" ? "severe" : f.level === "medium" ? "mild" : "ok"}">${f.level === "high" ? "High" : f.level === "medium" ? "Medium" : "Low"}</span><div><p>${esc(f.text)}</p>${itemEvidenceHtml(f.evidence, id, dir)}${sourceLink ? `<p class="reason">Source: ${sourceLink}</p>` : ""}<div style="margin-top:var(--space-1)">${seenStatus}</div></div></li>`;
  }).join("");
  const tabCHtml = `<p class="muted" style="margin-bottom:var(--space-2)">Things that get expensive later. Written for the planner.</p>${flagItems ? `<ul class="flags" id="flags">${flagItems}</ul>` : `<p class="muted">No risks found.</p>`}`;

  return page(`Visit ${visitTitle}`, `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
${modeNote ? `<p class="note">${esc(modeNote)}</p>` : ""}
${headerHtml}
${tabBarHtml}
<section id="tab-open" class="tab-panel" role="tabpanel" aria-labelledby="tab-btn-open"${activeTab !== "open" ? " hidden" : ""}>${tabAHtml}</section>
<section id="tab-checklist" class="tab-panel" role="tabpanel" aria-labelledby="tab-btn-checklist"${activeTab !== "checklist" ? " hidden" : ""}>${tabBHtml}</section>
<section id="tab-risks" class="tab-panel" role="tabpanel" aria-labelledby="tab-btn-risks"${activeTab !== "risks" ? " hidden" : ""}>${tabCHtml}</section>
<script>
const tabButtons = [...document.querySelectorAll(".tab-btn")];
const tabPanels = { open: document.getElementById("tab-open"), checklist: document.getElementById("tab-checklist"), risks: document.getElementById("tab-risks") };
function activateTab(name) {
  for (const b of tabButtons) b.setAttribute("aria-selected", String(b.dataset.tab === name));
  for (const [k, el] of Object.entries(tabPanels)) if (el) el.hidden = k !== name;
  const nextUrl = new URL(location.href);
  nextUrl.searchParams.set("tab", name);
  history.replaceState(null, "", nextUrl.toString());
}
for (const b of tabButtons) b.addEventListener("click", () => activateTab(b.dataset.tab));
for (const sw of document.querySelectorAll("[data-switch-tab]")) {
  sw.addEventListener("click", () => activateTab(sw.getAttribute("data-switch-tab")));
}
for (const btn of document.querySelectorAll(".row-change-btn")) {
  btn.addEventListener("click", () => {
    const box = document.getElementById(btn.getAttribute("data-target"));
    if (box) box.hidden = !box.hidden;
  });
}
for (const up of document.querySelectorAll(".slot-photo-upload")) {
  up.addEventListener("change", async (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { alert(file.name + " is larger than 10 MB."); return; }
    let putUrl = "/visits/${esc(id)}/photos/" + encodeURIComponent(file.name);
    if (location.hostname.endsWith(".vercel.app") && file.size > 4 * 1024 * 1024) putUrl = "/upload-proxy" + putUrl;
    const putRes = await fetch(putUrl, { method: "PUT", body: file });
    if (!putRes.ok) { const err = await putRes.json().catch(() => ({})); alert(err.error || "Could not save photo."); return; }
    const slot = input.getAttribute("data-slot");
    const targetTab = input.getAttribute("data-tab") || "open";
    const moveRes = await fetch("/visits/${esc(id)}/slots/move", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ photo: file.name, slot, perceive: "1", tab: targetTab }).toString(),
    });
    if (moveRes.redirected) location.href = moveRes.url; else location.href = "/visits/${esc(id)}?tab=" + encodeURIComponent(targetTab);
  });
}
const copyBtn = document.getElementById("copy-upload-link");
if (copyBtn) {
  copyBtn.addEventListener("click", async () => {
    const input = document.getElementById("upload-link-url");
    const status = document.getElementById("copy-upload-msg");
    if (!input) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(input.value);
      else { input.select(); document.execCommand("copy"); }
      if (status) status.textContent = "Copied.";
    } catch {
      input.select();
      if (status) status.textContent = "Selected.";
    }
  });
}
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
  const loc = readVisitLocation(dir, previous);
  if (loc) {
    filled.address = loc.address;
    filled.location = loc;
  }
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
  } else {
    const localById = new Map(loadAll(req).map((v) => [v.id, v]));
    visits = visits.map((v) => {
      const diskFilled = existsSync(join(VISITS, v.id, "filled.json")) ? loadVisitFilled(v.id, join(VISITS, v.id), req) : null;
      return diskFilled ? { ...v, filled: diskFilled } : v;
    });
    const seenIds = new Set(visits.map((v) => v.id));
    for (const [id, localVisit] of localById) {
      if (!seenIds.has(id)) visits.push(localVisit);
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
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://maps.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' https://maps.googleapis.com https://maps.gstatic.com; img-src 'self' data: blob: https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://*.ggpht.com https://*.google.com; connect-src 'self' https://maps.googleapis.com https://places.googleapis.com https://*.googleapis.com https://maps.gstatic.com; frame-src 'self' https://www.google.com https://maps.google.com; media-src 'self' blob:",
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
  const authMandatory = !isOffline() && !isHostedDemo() && (process.env.JAGRO_REQUIRE_AUTH === "1" || !isPublicLive()) && vonageStatus({ hosted: isHosted(), demo: isDemo() || isHostedDemo() }).enabled;
  const signInAvailable = authMandatory || (!isOffline() && !isDemo() && vonageStatus({ hosted: true, demo: false }).enabled);
  if (path[0] === "login" && path.length === 1) {
    if (!signInAvailable) return redirect(res, "/");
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
    if (!signInAvailable) return redirect(res, "/");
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
  if (authMandatory && !isPublicAsset) {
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
    return send(res, 200, page("Jagro visits", homeHtml(visits, noteText, isDemo()), "/"));
  }
  if (method === "GET" && ((path[0] === "new" && path.length === 1) || (path[0] === "visits" && path[1] === "new" && path.length === 2))) {
    const mapsCfg = await getMapsRuntimeConfig();
    return send(res, 200, newVisitPage(mapsCfg));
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
      if (!existsSync(join(dir, "filled.json"))) {
        const filled = await runFill(dir, {}, true);
        await syncVisitToClickHouse(name, dir, filled);
      }
    }
    return redirect(res, "/");
  }
  if (method === "POST" && path[0] === "visits" && path.length === 1) {
    if (isDemo() || isBrowserState()) return denyDemo(req, res);
    const id = slug(url.searchParams.get("name") ?? "");
    if (!id) return json(res, 400, { error: "Give the visit a name with letters or numbers." });
    if (existsSync(join(VISITS, id))) return json(res, 409, { error: `A visit named ${id} already exists. Nothing was changed.` });
    let checklist: Checklist;
    let templateMappingPath = "";
    const templateId = url.searchParams.get("template");
    const rawBody = (await readBody(req)).toString("utf8").trim();
    if (templateId && !rawBody) {
      const match = getAvailableChecklistTemplates().find((t) => t.id === templateId);
      if (match && existsSync(match.path)) {
        checklist = JSON.parse(readFileSync(match.path, "utf8")) as Checklist;
        const mPath = join(dirname(match.path), "checklist.mapping.json");
        if (existsSync(mPath)) templateMappingPath = mPath;
      } else {
        return json(res, 400, { error: "Unknown checklist template." });
      }
    } else {
      try { checklist = JSON.parse(rawBody); } catch { return json(res, 400, { error: "That file is not valid. Nothing was saved." }); }
    }
    if (!Array.isArray(checklist?.blocks)) return json(res, 400, { error: "That file has no blocks, so it is not a checklist template. Nothing was saved." });
    mkdirSync(join(VISITS, id, "photos"), { recursive: true });
    writeFileSync(join(VISITS, id, "checklist.json"), JSON.stringify(checklist, null, 2));
    if (templateMappingPath) cpSync(templateMappingPath, join(VISITS, id, "checklist.mapping.json"));
    const initAddress = url.searchParams.get("address");
    if (initAddress) writeVisitAddress(join(VISITS, id), initAddress);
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
  if (method === "GET" && path.length === 2) {
    const mapsCfg = await getMapsRuntimeConfig();
    return send(res, 200, visitPage(id, dir, url.searchParams.get("notice") ?? "", req, url, mapsCfg));
  }
  if (method === "GET" && path.length === 3 && path[2] === "slots") {
    const uploadLink = url.searchParams.get("upload_link");
    const uploadSlot = url.searchParams.get("upload_slot");
    if (uploadLink) {
      const q = new URLSearchParams({ tab: "open", upload_link: uploadLink, ...(uploadSlot ? { upload_slot: uploadSlot } : {}) });
      return redirect(res, `/visits/${encodeURIComponent(id)}?${q.toString()}`);
    }
    return redirect(res, `/visits/${encodeURIComponent(id)}?tab=checklist`);
  }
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
    const photo = safeName(form.get("photo") ?? "");
    const slot = form.get("slot") ?? "";
    const targetTab = sanitizeTab(form.get("tab"));
    if (!photo || !slot) return redirect(res, `/visits/${id}?tab=${targetTab}&notice=${encodeURIComponent("Choose a photo and slot.")}`);
    const fPath = join(dir, "filled.json");
    if (!existsSync(fPath)) return redirect(res, `/visits/${id}?tab=${targetTab}&notice=${encodeURIComponent("Fill the checklist first.")}`);
    if (form.get("perceive") === "1" && !isOffline()) {
      try { await perceive(rel(dir), photo); } catch {}
    }
    const previous = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    const slotOverrides = { ...(previous.slotOverrides ?? {}), [photo]: slot };
    const visit = loadVisit(rel(dir));
    const { mapping, rules } = loadConfig();
    const template = readTemplateMapping(rel(dir));
    const { items, order, facts } = reconcile(visit, mapping, previous.overrides ?? {}, template, slotOverrides);
    const verifiedPath = join(dir, "verified.json");
    if (existsSync(verifiedPath)) {
      try {
        const saved = JSON.parse(readFileSync(verifiedPath, "utf8")) as { checks?: { item: string; verdict: string; reason: string }[] };
        applyVerifyChecks(items, saved.checks ?? []);
      } catch {}
    }
    const flags = flag(rules, { facts, photos: visit.photos, items });
    const updated: Filled = { ...previous, items, order, flags, slotOverrides };
    writeFileSync(fPath, JSON.stringify(updated, null, 2));
    await syncVisitToClickHouse(id, dir, updated);
    return redirect(res, `/visits/${id}?tab=${targetTab}`);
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
        location: `/visits/${id}?tab=risks#flags`,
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
    await syncVisitToClickHouse(id, dir, filled);
    return redirect(res, `/visits/${id}?tab=risks#flags`);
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
