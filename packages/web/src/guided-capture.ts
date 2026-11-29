/**
 * Guided phone capture routes and mobile UI (`/visits/:id/capture`,
 * `POST /visits/:id/capture-check`, and `POST /visits/:id/capture-skip`).
 *
 * Walks through required checklist photo slots in display order, downscales photos in the
 * browser to at most 1600 pixels JPEG, runs deterministic pixel checks (darkness, glare,
 * blur) with zero model calls, and runs Stage 1 `perceive` once when online to verify the
 * subject while caching `.observations.json` so a later `fill` spends zero duplicate calls.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { flag } from "../../pipeline/src/flags.ts";
import {
  analyzePhotoPixels,
  evaluateSubjectMatch,
  findCachedPhotoObservations,
  listCaptureSlots,
  QUALITY_THRESHOLDS,
  PLAIN_QUALITY_REASONS,
  readCaptureState,
  validatePhotoMagicBytes,
  writeCaptureState,
  type CaptureSlot,
  type PixelMetrics,
} from "../../pipeline/src/photo-quality.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { applyVerifyChecks, perceive, readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Checklist, Filled, Observations } from "../../pipeline/src/types.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import {
  clickhouseStatus,
  endpointFor,
  ensureClickHouseTables,
  saveVisitToClickHouse,
} from "../../providers/src/index.ts";
import { drawnState, ring } from "./brand.ts";
import { findVisitDir, isBrowserState } from "./browser-state.ts";
import type { RouteContext, RouteHandler } from "./routes.ts";

const IMAGE_FILE = /\.(jpe?g|png|webp|heic)$/i;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTOS_PER_VISIT = 15;

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&quot;", '"': "&quot;" }[c] ?? "&gt;"));

function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) => {
    if (c === "&") return "&amp;";
    if (c === "<") return "&lt;";
    if (c === ">") return "&gt;";
    return "&quot;";
  });
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
const safeFile = (s: string) => basename(s).replace(/[^A-Za-z0-9._-]/g, "_");

/** Shared client-side helper to downscale large photos to <= 1600px JPEG and compute canonical pixel metrics. */
export function renderClientCanvasHelperScript(): string {
  return `
const JAGRO_QUALITY_LIMITS = ${JSON.stringify(QUALITY_THRESHOLDS)};
const JAGRO_PLAIN_REASONS = ${JSON.stringify(PLAIN_QUALITY_REASONS)};

async function jagroPrepareAndInspectPhoto(fileOrBlob, rawName) {
  const fallbackName = String(rawName || (fileOrBlob && fileOrBlob.name) || "photo.jpg");
  if (typeof document === "undefined" || !fileOrBlob) {
    return { blob: fileOrBlob, filename: fallbackName, metrics: null, verdict: null };
  }
  let bitmap = null;
  let imgEl = null;
  let origW = 0;
  let origH = 0;
  try {
    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(fileOrBlob);
      origW = bitmap.width;
      origH = bitmap.height;
    } else {
      imgEl = await new Promise((resolve, reject) => {
        const el = new Image();
        const url = URL.createObjectURL(fileOrBlob);
        el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
        el.onerror = (err) => { URL.revokeObjectURL(url); reject(err); };
        el.src = url;
      });
      origW = imgEl.naturalWidth || imgEl.width;
      origH = imgEl.naturalHeight || imgEl.height;
    }
  } catch {
    return { blob: fileOrBlob, filename: fallbackName, metrics: null, verdict: null };
  }

  const source = bitmap || imgEl;
  if (!source || origW <= 0 || origH <= 0) {
    if (bitmap && bitmap.close) bitmap.close();
    return { blob: fileOrBlob, filename: fallbackName, metrics: null, verdict: null };
  }

  const qaScale = Math.min(1, JAGRO_QUALITY_LIMITS.canonicalMaxDim / Math.max(origW, origH));
  const qaW = Math.max(1, Math.round(origW * qaScale));
  const qaH = Math.max(1, Math.round(origH * qaScale));
  const qaCanvas = document.createElement("canvas");
  qaCanvas.width = qaW;
  qaCanvas.height = qaH;
  const qaCtx = qaCanvas.getContext("2d", { willReadFrequently: true });
  let metrics = null;
  let verdict = null;

  if (qaCtx) {
    qaCtx.drawImage(source, 0, 0, qaW, qaH);
    const pixels = qaCtx.getImageData(0, 0, qaW, qaH).data;
    const total = qaW * qaH;
    const luma = new Float64Array(total);
    let sum = 0;
    let glareCount = 0;
    let centerCount = 0;
    let centerGlareCount = 0;
    const x0 = Math.floor(qaW * 0.15);
    const x1 = Math.ceil(qaW * 0.85);
    const y0 = Math.floor(qaH * 0.25);
    const y1 = Math.ceil(qaH * 0.88);

    for (let y = 0; y < qaH; y++) {
      const inY = y >= y0 && y < y1;
      for (let x = 0; x < qaW; x++) {
        const idx = y * qaW + x;
        const p = idx * 4;
        const v = (77 * pixels[p] + 150 * pixels[p + 1] + 29 * pixels[p + 2]) >> 8;
        luma[idx] = v;
        sum += v;
        const bright = v >= 250;
        if (bright) glareCount += 1;
        if (inY && x >= x0 && x < x1) {
          centerCount += 1;
          if (bright) centerGlareCount += 1;
        }
      }
    }

    let lapSum = 0;
    let lapSq = 0;
    let lapN = 0;
    for (let y = 1; y < qaH - 1; y++) {
      const row = y * qaW;
      for (let x = 1; x < qaW - 1; x++) {
        const idx = row + x;
        const lap = 4 * luma[idx] - luma[idx - 1] - luma[idx + 1] - luma[idx - qaW] - luma[idx + qaW];
        lapSum += lap;
        lapSq += lap * lap;
        lapN += 1;
      }
    }
    const lapMean = lapN > 0 ? lapSum / lapN : 0;
    const lapVar = lapN > 0 ? Math.max(0, lapSq / lapN - lapMean * lapMean) : 0;

    metrics = {
      width: origW,
      height: origH,
      meanLuminance: Math.round((sum / total) * 100) / 100,
      laplacianVariance: Math.round(lapVar * 100) / 100,
      glareRatio: Math.round((glareCount / total) * 10000) / 10000,
      centerGlareRatio: centerCount > 0 ? Math.round((centerGlareCount / centerCount) * 10000) / 10000 : 0,
    };

    if (origW >= JAGRO_QUALITY_LIMITS.minCheckDimension && origH >= JAGRO_QUALITY_LIMITS.minCheckDimension) {
      if (metrics.meanLuminance < JAGRO_QUALITY_LIMITS.darkMaxLuminance) {
        verdict = { passed: false, issue: "dark", reason: JAGRO_PLAIN_REASONS.dark };
      } else if (
        metrics.meanLuminance > JAGRO_QUALITY_LIMITS.glareMaxMeanLuminance ||
        metrics.glareRatio > JAGRO_QUALITY_LIMITS.glareMaxOverallRatio ||
        (metrics.centerGlareRatio > JAGRO_QUALITY_LIMITS.glareMaxCenterRatio &&
          metrics.meanLuminance > JAGRO_QUALITY_LIMITS.glareCenterMinMeanLuminance)
      ) {
        verdict = { passed: false, issue: "glare", reason: JAGRO_PLAIN_REASONS.glare };
      } else if (metrics.laplacianVariance < JAGRO_QUALITY_LIMITS.blurMinLaplacianVariance) {
        verdict = { passed: false, issue: "blurred", reason: JAGRO_PLAIN_REASONS.blurred };
      } else {
        verdict = { passed: true, issue: null, reason: "" };
      }
    }
  }

  const maxUploadDim = 1600;
  const needsResize =
    origW > maxUploadDim ||
    origH > maxUploadDim ||
    fileOrBlob.size > 2 * 1024 * 1024 ||
    /\\.(heic|webp)$/i.test(fallbackName);

  let outBlob = fileOrBlob;
  let outName = fallbackName;
  if (needsResize) {
    const outScale = Math.min(1, maxUploadDim / Math.max(origW, origH));
    const outW = Math.max(1, Math.round(origW * outScale));
    const outH = Math.max(1, Math.round(origH * outScale));
    const outCanvas = document.createElement("canvas");
    outCanvas.width = outW;
    outCanvas.height = outH;
    const outCtx = outCanvas.getContext("2d");
    if (outCtx) {
      outCtx.drawImage(source, 0, 0, outW, outH);
      const jpegBlob = await new Promise((resolve) => outCanvas.toBlob(resolve, "image/jpeg", 0.86));
      if (jpegBlob && jpegBlob.size > 0) {
        outBlob = jpegBlob;
        outName = fallbackName.replace(/\\.[^.]+$/, "") + ".jpg";
        if (!/\\.jpe?g$/i.test(outName)) outName = outName + ".jpg";
      }
    }
  }
  if (bitmap && bitmap.close) bitmap.close();
  return { blob: outBlob, filename: outName, metrics, verdict };
}
`;
}

/** Secondary action markup inside Step 1 on `/new`. */
export function renderNewVisitGuidedActionHtml(): string {
  return `<div class="row" style="margin-top:var(--space-2);align-items:center">
      <button type="button" id="guided-capture-btn">Guided phone capture</button>
      <span class="reason" style="margin:0">Walks through each required photo and checks clarity on the spot.</span>
    </div>`;
}

/** Client script hooked into `/new` for starting a guided capture visit and downscaling large uploads. */
export function renderNewVisitGuidedScript(): string {
  return `
${renderClientCanvasHelperScript()}
const guidedCaptureBtn = document.getElementById("guided-capture-btn");
if (guidedCaptureBtn) {
  guidedCaptureBtn.addEventListener("click", async () => {
    msgEl.textContent = "";
    const tVal = selEl ? selEl.value : "__custom__";
    let checklistBody = "";
    if (tVal === "__custom__") {
      const cInput = document.getElementById("checklist");
      const cFile = cInput && cInput.files && cInput.files[0];
      if (!cFile) { msgEl.textContent = "Choose a checklist file."; return; }
      checklistBody = await cFile.text();
    }
    guidedCaptureBtn.disabled = true;
    msgEl.textContent = "Opening guided phone capture...";
    const now = new Date();
    const baseSlug = "visit-" + now.toISOString().slice(5, 19).replace(/[^0-9]/g, "").slice(0, 10);
    let visitId = baseSlug;
    for (let attempt = 0; attempt < 4; attempt++) {
      const tryId = attempt === 0 ? baseSlug : baseSlug + "-" + attempt;
      const createUrl = "/visits?name=" + encodeURIComponent(tryId) + (tVal !== "__custom__" ? "&template=" + encodeURIComponent(tVal) : "");
      const res = await fetch(createUrl, { method: "POST", body: checklistBody || undefined });
      if (res.status === 409) continue;
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        msgEl.textContent = out.error || "Could not create the visit.";
        guidedCaptureBtn.disabled = false;
        return;
      }
      visitId = out.id;
      break;
    }
    await releaseWalkthroughVideoSession();
    await saveVisitLocation(visitId);
    for (let idx = 0; idx < pickedFiles.length; idx++) {
      const prepared = await jagroPrepareAndInspectPhoto(pickedFiles[idx], pickedFiles[idx].name);
      let target = "/visits/" + encodeURIComponent(visitId) + "/photos/" + encodeURIComponent(prepared.filename);
      if (location.hostname.endsWith(".vercel.app") && prepared.blob.size > 4 * 1024 * 1024) target = "/upload-proxy" + target;
      await fetch(target, { method: "PUT", body: prepared.blob });
    }
    const rawTranscript = transcriptTextEl.value.trim() || loadedTranscriptText;
    const transcriptPayload = buildTranscriptPayload(rawTranscript);
    if (transcriptPayload) {
      await fetch("/visits/" + encodeURIComponent(visitId) + "/transcript", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(transcriptPayload),
      });
    }
    location.href = "/visits/" + encodeURIComponent(visitId) + "/capture";
  });
}
`;
}

/** Link button opening `/visits/:id/capture` (optionally focused on a single slot). */
export function renderVisitGuidedCaptureLinkHtml(visitId: string, slotId?: string): string {
  const qs = slotId ? `?slot=${encodeURIComponent(slotId)}` : "";
  return `<a class="button" href="/visits/${escapeHtml(visitId)}/capture${qs}">Guided capture</a>`;
}

function resolveCaptureFilename(
  photosDir: string,
  requestedName: string,
  slotId: string,
  slotOverrides: Record<string, string>,
): string {
  const cleaned = safeFile(requestedName || "photo.jpg");
  const ext = IMAGE_FILE.test(cleaned) ? extname(cleaned).toLowerCase() : ".jpg";
  const rawStem = IMAGE_FILE.test(cleaned) ? cleaned.slice(0, -ext.length) : cleaned;
  const isGenericMobileName = /^(?:image|photo|capture)$/i.test(rawStem);
  const baseStem = isGenericMobileName
    ? `photo-${String(Object.keys(slotOverrides).length + 1).padStart(2, "0")}`
    : (rawStem || "photo");

  let candidate = `${baseStem}${ext}`;
  let suffix = 2;
  while (existsSync(join(photosDir, candidate))) {
    const existingOwner = slotOverrides[candidate];
    if (!isGenericMobileName && (!existingOwner || existingOwner === slotId)) {
      return candidate;
    }
    if (existingOwner === slotId) {
      return candidate;
    }
    candidate = `${baseStem}-${suffix}${ext}`;
    suffix += 1;
  }
  return candidate;
}

function loadFilledFromDisk(dir: string): Filled | null {
  const fPath = join(dir, "filled.json");
  if (!existsSync(fPath)) return null;
  try {
    return JSON.parse(readFileSync(fPath, "utf8")) as Filled;
  } catch {
    return null;
  }
}

function listExistingPhotos(dir: string): string[] {
  const folder = join(dir, "photos");
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((f) => IMAGE_FILE.test(f)).sort();
}

async function refreshFilledOnDiskIfPresent(
  visitId: string,
  dir: string,
  slotOverrides: Record<string, string>,
  ctx: RouteContext,
): Promise<Filled | null> {
  const fPath = join(dir, "filled.json");
  if (!existsSync(fPath)) return null;
  const previous = JSON.parse(readFileSync(fPath, "utf8")) as Filled;
  const mergedSlots = { ...(previous.slotOverrides ?? {}), ...slotOverrides };
  const visit = loadVisit(dir);
  const { mapping, rules } = loadConfig();
  const template = readTemplateMapping(dir);
  const { items, order, facts } = reconcile(visit, mapping, previous.overrides ?? {}, template, mergedSlots);
  const verifiedPath = join(dir, "verified.json");
  if (existsSync(verifiedPath)) {
    try {
      const saved = JSON.parse(readFileSync(verifiedPath, "utf8")) as { checks?: { item: string; verdict: string; reason: string }[] };
      applyVerifyChecks(items, saved.checks ?? []);
    } catch {}
  }
  const flags = flag(rules, { facts, photos: visit.photos, items });
  const updated: Filled = {
    ...previous,
    items,
    order,
    flags,
    slotOverrides: mergedSlots,
  };
  writeFileSync(fPath, JSON.stringify(updated, null, 2));

  if (
    !ctx.isOffline &&
    !ctx.isDemo &&
    !ctx.isHostedDemo &&
    clickhouseStatus().ok &&
    !(process.env.NODE_TEST_CONTEXT && !/(127\.0\.0\.1|localhost)/.test(process.env.CLICKHOUSE_URL || ""))
  ) {
    try {
      let visitDate = updated.date;
      if (!visitDate) {
        try {
          visitDate = statSync(join(dir, "checklist.json")).mtime.toISOString().slice(0, 10);
        } catch {}
      }
      await ensureClickHouseTables();
      await saveVisitToClickHouse(visitId, visitDate ?? new Date().toISOString().slice(0, 10), updated);
    } catch {}
  }
  return updated;
}

function renderGuidedCapturePage(
  visitId: string,
  dir: string,
  checklist: Checklist,
  slots: CaptureSlot[],
  requestedSlotId: string,
  offlineActive: boolean,
  pageFn: RouteContext["page"],
): string {
  const visitTitle = !checklist.name || checklist.name === "checklist" ? visitId : checklist.name;
  const requiredSlots = slots.filter((s) => s.required);
  const targetList = requiredSlots.length > 0 ? requiredSlots : slots;

  if (targetList.length === 0) {
    return pageFn(
      `Guided capture - ${visitTitle}`,
      `<p><a href="/visits/${escapeHtml(visitId)}">Back to visit ${escapeHtml(visitTitle)}</a></p>
      ${drawnState(
        "nothing-open",
        "No required photos on this checklist.",
        "Every question on this checklist is answered from the conversation or by a person.",
        `<a class="button primary" href="/visits/${escapeHtml(visitId)}">Open visit</a>`,
        "h1",
      )}`,
      "/visits",
    );
  }

  const totalCount = targetList.length;
  const capturedCount = targetList.filter((s) => s.status === "captured").length;
  const allCaptured = capturedCount === totalCount;

  let activeIdx = targetList.findIndex((s) => s.slotId === requestedSlotId);
  if (activeIdx < 0) activeIdx = targetList.findIndex((s) => s.status === "needed");
  if (activeIdx < 0) activeIdx = targetList.findIndex((s) => s.status !== "captured");
  if (activeIdx < 0) activeIdx = 0;
  const activeSlot = targetList[activeIdx];

  const offlineNote = offlineActive
    ? `<p class="note" id="capture-offline-note" role="status">Offline mode is active. Brightness, glare and sharpness are checked on your phone. Subject matching runs when connected.</p>`
    : `<p class="note" id="capture-offline-note" role="status" hidden>Connection lost. Brightness, glare and sharpness are checked on your phone.</p>`;

  const stepItemsHtml = targetList
    .map((s, idx) => {
      const isCurrent = idx === activeIdx && !allCaptured;
      const chip =
        s.status === "captured"
          ? `<span class="state ok">Filled</span>`
          : isCurrent
            ? `<span class="state mild">Current</span>`
            : s.status === "skipped"
              ? `<span class="state seen">Skipped</span>`
              : `<span class="state severe">Missing</span>`;
      const thumb = s.capturedFiles[0]
        ? `<a href="/visits/${escapeHtml(visitId)}/photos/${escapeHtml(s.capturedFiles[0])}" target="_blank" rel="noopener"><img src="/visits/${escapeHtml(visitId)}/photos/${escapeHtml(s.capturedFiles[0])}" alt="${escapeHtml(s.displayLabel)}" loading="lazy"></a>`
        : "";
      const actionLabel = s.status === "captured" ? "Retake" : isCurrent ? "Selected" : "Select";
      return `<li class="capture-step${isCurrent ? " is-current" : ""}" data-slot-id="${escapeHtml(s.slotId)}">
        <div class="capture-step-head">
          <div>
            <span class="muted" style="font-size:var(--size-small)">Photo ${idx + 1} of ${totalCount}</span>
            <h3>${escapeHtml(s.displayLabel)}</h3>
          </div>
          ${chip}
        </div>
        <div class="capture-step-actions">
          ${thumb}
          <button type="button" class="step-select-btn" data-index="${idx}"${isCurrent ? " disabled" : ""}>${actionLabel}</button>
          ${isCurrent ? `<span class="reason" style="margin:0">Active above.</span>` : ""}
        </div>
      </li>`;
    })
    .join("");

  const body = `<p><a href="/visits/${escapeHtml(visitId)}">Back to visit ${escapeHtml(visitTitle)}</a></p>
${offlineNote}

<div class="band" id="capture-active-band"${allCaptured ? " hidden" : ""}>
  <div class="hero">
    <div>
      <p class="muted" id="capture-step-counter" style="margin:0;font-weight:700">Photo ${activeIdx + 1} of ${totalCount}</p>
      <h1 id="capture-slot-heading">${escapeHtml(activeSlot.itemTitle)}</h1>
      <p id="capture-slot-guidance"><strong>Needed:</strong> ${escapeHtml(activeSlot.partLabel)}. ${escapeHtml(activeSlot.guidance)}</p>
    </div>
    <div class="loop" id="capture-loop-wrap">
      ${ring(capturedCount, totalCount)}
      <div>
        <strong id="capture-loop-count">${capturedCount} of ${totalCount} required photos filled</strong>
        <span id="capture-loop-sub">${totalCount - capturedCount} still open</span>
      </div>
    </div>
  </div>
</div>

<div class="ready-band" id="capture-done-band"${allCaptured ? "" : " hidden"}>
  <p style="font-weight:700;margin:0;color:var(--ok)">Guided capture</p>
  <h1 id="done-heading" style="margin:0;color:var(--ok)">${capturedCount} of ${totalCount} required photos filled.</h1>
  <p id="done-sub">Nothing left open in guided capture. Fill the checklist now to combine your photos and conversation.</p>
  <form method="post" action="/visits/${escapeHtml(visitId)}/fill" id="done-fill-form">
    <button type="submit" class="${allCaptured ? "primary" : ""}" id="done-fill-btn">Finish and fill checklist</button>
  </form>
</div>

<section class="panel capture-panel" id="capture-controls-section" aria-label="Camera controls"${allCaptured ? " hidden" : ""}>
  <div class="capture-actions" id="picker-actions">
    <label for="capture-camera-input" class="button${allCaptured ? "" : " primary"}" id="take-photo-label" tabindex="0" role="button">Take photo</label>
    <input type="file" id="capture-camera-input" accept="image/*" capture="environment" class="sr-only">
    <label for="capture-gallery-input" class="button" id="choose-photo-label" tabindex="0" role="button">Choose existing photo</label>
    <input type="file" id="capture-gallery-input" accept="image/*" class="sr-only">
    <button type="button" id="open-live-camera-btn">Use live camera</button>
    <button type="button" id="skip-slot-btn">Skip for now</button>
  </div>

  <div class="capture-viewfinder-wrap" id="live-camera-wrap" hidden>
    <div class="capture-viewfinder">
      <video id="capture-live-video" playsinline muted autoplay aria-label="Live rear camera preview"></video>
    </div>
    <div class="row" style="margin-top:var(--space-2)">
      <button type="button" id="snap-live-frame-btn">Capture frame</button>
      <button type="button" id="close-live-camera-btn">Close camera</button>
    </div>
  </div>

  <p class="reason" id="camera-status-msg" role="status" aria-live="polite"></p>

  <div class="capture-loading" id="capture-loading-box" role="status" aria-live="polite" hidden>
    <p><strong id="capture-loading-title">Checking photo clarity and subject</strong></p>
    <p class="reason" style="margin:0">Wait a moment while Jagro checks brightness, sharpness and subject.</p>
  </div>

  <div class="capture-alert" id="capture-retake-box" role="alert" aria-live="assertive" hidden>
    <div class="capture-alert-top">
      <span class="state mild" id="retake-state-word">Check</span>
      <strong id="retake-heading">Retake needed</strong>
    </div>
    <div class="capture-alert-body">
      <img id="retake-thumb" alt="Preview of photo that needs a retake" hidden>
      <p id="retake-reason-text" style="margin:0"></p>
    </div>
    <div class="row" style="margin-top:var(--space-2)">
      <button type="button" id="retake-now-btn">Retake photo</button>
      <button type="button" id="save-other-slot-btn" hidden>File under matching slot</button>
      <button type="button" id="keep-anyway-btn">Keep anyway</button>
    </div>
  </div>

  <div class="capture-accepted" id="capture-accepted-box" role="status" aria-live="polite" hidden>
    <span class="state ok">Filled</span>
    <span id="capture-accepted-text"></span>
  </div>
</section>

<section aria-labelledby="slots-list-heading">
  <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:var(--space-2)">
    <h2 id="slots-list-heading" style="margin:0">Required photos (${capturedCount} of ${totalCount})</h2>
    <form method="post" action="/visits/${escapeHtml(visitId)}/fill" id="partial-fill-form"${allCaptured ? " hidden" : ""}>
      <button type="submit" id="partial-fill-btn">Finish and fill checklist</button>
    </form>
  </div>
  <ul class="capture-steps" id="capture-steps-list">${stepItemsHtml}</ul>
</section>

<script>
${renderClientCanvasHelperScript()}

const VISIT_ID = ${JSON.stringify(visitId)};
let slotsState = ${JSON.stringify(targetList)};
let currentIdx = ${activeIdx};
let pendingCandidate = null;
let pendingSuggestedSlot = null;
let liveStream = null;

const activeBandEl = document.getElementById("capture-active-band");
const doneBandEl = document.getElementById("capture-done-band");
const doneHeadingEl = document.getElementById("done-heading");
const doneFillBtn = document.getElementById("done-fill-btn");
const partialFillForm = document.getElementById("partial-fill-form");
const controlsSectionEl = document.getElementById("capture-controls-section");
const stepCounterEl = document.getElementById("capture-step-counter");
const slotHeadingEl = document.getElementById("capture-slot-heading");
const slotGuidanceEl = document.getElementById("capture-slot-guidance");
const loopWrapEl = document.getElementById("capture-loop-wrap");
const slotsHeadingEl = document.getElementById("slots-list-heading");
const stepsListEl = document.getElementById("capture-steps-list");

const takePhotoLabel = document.getElementById("take-photo-label");
const choosePhotoLabel = document.getElementById("choose-photo-label");
const cameraInput = document.getElementById("capture-camera-input");
const galleryInput = document.getElementById("capture-gallery-input");
const openCameraBtn = document.getElementById("open-live-camera-btn");
const skipSlotBtn = document.getElementById("skip-slot-btn");

const liveWrapEl = document.getElementById("live-camera-wrap");
const liveVideoEl = document.getElementById("capture-live-video");
const snapFrameBtn = document.getElementById("snap-live-frame-btn");
const closeCameraBtn = document.getElementById("close-live-camera-btn");
const cameraStatusMsg = document.getElementById("camera-status-msg");

const loadingBox = document.getElementById("capture-loading-box");
const retakeBox = document.getElementById("capture-retake-box");
const retakeThumb = document.getElementById("retake-thumb");
const retakeReasonText = document.getElementById("retake-reason-text");
const retakeNowBtn = document.getElementById("retake-now-btn");
const saveOtherSlotBtn = document.getElementById("save-other-slot-btn");
const keepAnywayBtn = document.getElementById("keep-anyway-btn");
const acceptedBox = document.getElementById("capture-accepted-box");
const acceptedText = document.getElementById("capture-accepted-text");
const offlineNoteEl = document.getElementById("capture-offline-note");

function bindLabelKeyboard(labelEl, inputEl) {
  if (!labelEl || !inputEl) return;
  labelEl.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      inputEl.click();
    }
  });
}
bindLabelKeyboard(takePhotoLabel, cameraInput);
bindLabelKeyboard(choosePhotoLabel, galleryInput);

window.addEventListener("offline", () => { if (offlineNoteEl) offlineNoteEl.hidden = false; });

function escClient(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderRingSvg(filled, total) {
  const pct = total ? Math.round((filled / total) * 1000) / 10 : 0;
  return '<svg class="ring" viewBox="0 0 64 64" role="img" aria-label="' + filled + ' of ' + total + ' answers filled"><circle class="ring-track" cx="32" cy="32" r="24"/><circle class="ring-arc" cx="32" cy="32" r="24" pathLength="100" stroke-dasharray="' + pct + ' 100"/></svg>';
}

function syncPrimaryButtons(allDone) {
  takePhotoLabel.classList.remove("primary");
  snapFrameBtn.classList.remove("primary");
  retakeNowBtn.classList.remove("primary");
  doneFillBtn.classList.remove("primary");

  if (allDone) {
    doneFillBtn.classList.add("primary");
  } else if (!retakeBox.hidden) {
    retakeNowBtn.classList.add("primary");
  } else if (!liveWrapEl.hidden) {
    snapFrameBtn.classList.add("primary");
  } else {
    takePhotoLabel.classList.add("primary");
  }
}

function clearRetakeAlert() {
  retakeBox.hidden = true;
  if (retakeThumb.src && retakeThumb.src.startsWith("blob:")) {
    URL.revokeObjectURL(retakeThumb.src);
  }
  retakeThumb.removeAttribute("src");
  retakeThumb.hidden = true;
  saveOtherSlotBtn.hidden = true;
  pendingCandidate = null;
  pendingSuggestedSlot = null;
}

function renderAll(forceShowCapture) {
  const total = slotsState.length;
  const captured = slotsState.filter((s) => s.status === "captured").length;
  const allDone = captured === total && !forceShowCapture;

  slotsHeadingEl.textContent = "Required photos (" + captured + " of " + total + ")";
  doneHeadingEl.textContent = captured + " of " + total + " required photos filled.";

  if (allDone) {
    stopLiveCamera();
    activeBandEl.hidden = true;
    controlsSectionEl.hidden = true;
    doneBandEl.hidden = false;
    if (partialFillForm) partialFillForm.hidden = true;
  } else {
    activeBandEl.hidden = false;
    controlsSectionEl.hidden = false;
    doneBandEl.hidden = true;
    if (partialFillForm) partialFillForm.hidden = false;
    const slot = slotsState[currentIdx] || slotsState[0];
    stepCounterEl.textContent = "Photo " + (currentIdx + 1) + " of " + total;
    slotHeadingEl.textContent = slot.itemTitle;
    slotGuidanceEl.innerHTML = "<strong>Needed:</strong> " + escClient(slot.partLabel) + ". " + escClient(slot.guidance);
    loopWrapEl.innerHTML =
      renderRingSvg(captured, total) +
      '<div><strong id="capture-loop-count">' + captured + " of " + total + ' required photos filled</strong>' +
      '<span id="capture-loop-sub">' + (total - captured) + " still open</span></div>";
  }

  stepsListEl.innerHTML = slotsState.map((s, idx) => {
    const isCurrent = idx === currentIdx && !allDone;
    const chip = s.status === "captured"
      ? '<span class="state ok">Filled</span>'
      : isCurrent
        ? '<span class="state mild">Current</span>'
        : s.status === "skipped"
          ? '<span class="state seen">Skipped</span>'
          : '<span class="state severe">Missing</span>';
    const file = s.capturedFiles && s.capturedFiles[0];
    const thumb = file
      ? '<a href="/visits/' + encodeURIComponent(VISIT_ID) + '/photos/' + encodeURIComponent(file) + '" target="_blank" rel="noopener"><img src="/visits/' + encodeURIComponent(VISIT_ID) + '/photos/' + encodeURIComponent(file) + '" alt="' + escClient(s.displayLabel) + '" loading="lazy"></a>'
      : "";
    const actionLabel = s.status === "captured" ? "Retake" : isCurrent ? "Selected" : "Select";
    return '<li class="capture-step' + (isCurrent ? " is-current" : "") + '" data-slot-id="' + escClient(s.slotId) + '">' +
      '<div class="capture-step-head"><div><span class="muted" style="font-size:var(--size-small)">Photo ' + (idx + 1) + ' of ' + total + '</span><h3>' + escClient(s.displayLabel) + '</h3></div>' + chip + '</div>' +
      '<div class="capture-step-actions">' + thumb + '<button type="button" class="step-select-btn" data-index="' + idx + '"' + (isCurrent ? " disabled" : "") + '>' + actionLabel + '</button>' + (isCurrent ? '<span class="reason" style="margin:0">Active above.</span>' : "") + '</div></li>';
  }).join("");

  for (const btn of stepsListEl.querySelectorAll(".step-select-btn")) {
    btn.addEventListener("click", () => {
      const next = Number(btn.getAttribute("data-index") || "0");
      currentIdx = Math.max(0, Math.min(slotsState.length - 1, next));
      clearRetakeAlert();
      acceptedBox.hidden = true;
      renderAll(true);
      window.scrollTo({ top: 0, behavior: "instant" });
    });
  }

  syncPrimaryButtons(allDone);
}

function setBusy(busy) {
  loadingBox.hidden = !busy;
  openCameraBtn.disabled = busy;
  skipSlotBtn.disabled = busy;
  snapFrameBtn.disabled = busy;
  keepAnywayBtn.disabled = busy;
  saveOtherSlotBtn.disabled = busy;
  cameraInput.disabled = busy;
  galleryInput.disabled = busy;
}

function showRetakeAlert(reason, blob, suggestedSlot) {
  acceptedBox.hidden = true;
  retakeReasonText.textContent = reason;
  if (retakeThumb.src && retakeThumb.src.startsWith("blob:")) {
    URL.revokeObjectURL(retakeThumb.src);
  }
  if (blob) {
    retakeThumb.src = URL.createObjectURL(blob);
    retakeThumb.hidden = false;
  } else {
    retakeThumb.hidden = true;
  }
  pendingSuggestedSlot = suggestedSlot || null;
  if (suggestedSlot && suggestedSlot.slotId) {
    saveOtherSlotBtn.textContent = "File under " + suggestedSlot.displayLabel;
    saveOtherSlotBtn.hidden = false;
  } else {
    saveOtherSlotBtn.hidden = true;
  }
  retakeBox.hidden = false;
  syncPrimaryButtons(false);
}

function findNextOpenSlotIndex(afterIdx) {
  for (let offset = 1; offset <= slotsState.length; offset++) {
    const idx = (afterIdx + offset) % slotsState.length;
    if (slotsState[idx].status === "needed") return idx;
  }
  for (let offset = 1; offset <= slotsState.length; offset++) {
    const idx = (afterIdx + offset) % slotsState.length;
    if (slotsState[idx].status !== "captured") return idx;
  }
  return -1;
}

async function submitCandidateToSlot(candidate, targetSlotId, keepAnyway, stayOnCurrentStep) {
  setBusy(true);
  cameraStatusMsg.textContent = "";
  try {
    const qs = new URLSearchParams({
      slot: targetSlotId,
      filename: candidate.filename,
      ...(keepAnyway ? { keep: "1" } : {}),
    });
    let endpoint = "/visits/" + encodeURIComponent(VISIT_ID) + "/capture-check?" + qs.toString();
    if (location.hostname.endsWith(".vercel.app") && candidate.blob.size > 4 * 1024 * 1024) {
      endpoint = "/upload-proxy" + endpoint;
    }
    const headers = { "content-type": candidate.blob.type || "image/jpeg" };
    if (candidate.metrics) {
      headers["x-jagro-client-metrics"] = JSON.stringify(candidate.metrics);
    }
    const res = await fetch(endpoint, { method: "POST", headers, body: candidate.blob });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      pendingCandidate = candidate;
      showRetakeAlert(data.error || "Could not check this photo. Nothing was lost.", candidate.blob, null);
      return;
    }
    if (!data.accepted) {
      pendingCandidate = candidate;
      showRetakeAlert(data.reason || "Please retake this photo so details are clear.", candidate.blob, data.suggestedSlot || null);
      return;
    }

    if (Array.isArray(data.slots) && data.slots.length > 0) {
      slotsState = data.slots;
    }
    clearRetakeAlert();
    const savedSlot = slotsState.find((s) => s.slotId === targetSlotId);
    acceptedText.textContent = "Saved photo for " + (savedSlot ? savedSlot.displayLabel : targetSlotId) + ".";
    acceptedBox.hidden = false;

    if (!stayOnCurrentStep) {
      const nextIdx = findNextOpenSlotIndex(currentIdx);
      if (nextIdx >= 0) {
        currentIdx = nextIdx;
        renderAll(false);
      } else {
        renderAll(false);
      }
    } else {
      renderAll(false);
    }
  } catch {
    if (offlineNoteEl) offlineNoteEl.hidden = false;
    pendingCandidate = candidate;
    showRetakeAlert("Could not reach the workspace server. Check your connection and try again.", candidate.blob, null);
  } finally {
    setBusy(false);
  }
}

async function handleSelectedPhoto(fileOrBlob, rawName) {
  if (!fileOrBlob) return;
  if (fileOrBlob.size > 10 * 1024 * 1024) {
    showRetakeAlert("That file is larger than 10 MB. Nothing was saved.", null, null);
    return;
  }
  acceptedBox.hidden = true;
  clearRetakeAlert();
  setBusy(true);
  let prepared;
  try {
    prepared = await jagroPrepareAndInspectPhoto(fileOrBlob, rawName);
  } finally {
    setBusy(false);
  }

  // Layer 1: instant client-side pixel check (0 network bytes, works offline).
  if (prepared.verdict && !prepared.verdict.passed) {
    pendingCandidate = prepared;
    showRetakeAlert(prepared.verdict.reason, prepared.blob, null);
    return;
  }

  const slot = slotsState[currentIdx] || slotsState[0];
  await submitCandidateToSlot(prepared, slot.slotId, false, false);
}

cameraInput.addEventListener("change", async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = "";
  if (f) await handleSelectedPhoto(f, f.name);
});

galleryInput.addEventListener("change", async (ev) => {
  const f = ev.target.files && ev.target.files[0];
  ev.target.value = "";
  if (f) await handleSelectedPhoto(f, f.name);
});

retakeNowBtn.addEventListener("click", () => {
  clearRetakeAlert();
  syncPrimaryButtons(false);
  if (!liveWrapEl.hidden) {
    snapFrameBtn.focus();
  } else {
    cameraInput.click();
  }
});

keepAnywayBtn.addEventListener("click", async () => {
  if (!pendingCandidate) return;
  const slot = slotsState[currentIdx] || slotsState[0];
  await submitCandidateToSlot(pendingCandidate, slot.slotId, true, false);
});

saveOtherSlotBtn.addEventListener("click", async () => {
  if (!pendingCandidate || !pendingSuggestedSlot) return;
  await submitCandidateToSlot(pendingCandidate, pendingSuggestedSlot.slotId, false, true);
});

skipSlotBtn.addEventListener("click", async () => {
  const slot = slotsState[currentIdx] || slotsState[0];
  if (!slot) return;
  clearRetakeAlert();
  acceptedBox.hidden = true;
  slot.status = slot.status === "captured" ? "captured" : "skipped";
  try {
    const res = await fetch("/visits/" + encodeURIComponent(VISIT_ID) + "/capture-skip", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slotId: slot.slotId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data.slots) && data.slots.length > 0) {
      slotsState = data.slots;
    }
  } catch {}
  const nextIdx = findNextOpenSlotIndex(currentIdx);
  if (nextIdx >= 0) currentIdx = nextIdx;
  renderAll(true);
});

function stopLiveCamera() {
  if (liveStream) {
    for (const track of liveStream.getTracks()) track.stop();
    liveStream = null;
  }
  if (liveVideoEl) liveVideoEl.srcObject = null;
  if (liveWrapEl) liveWrapEl.hidden = true;
}

openCameraBtn.addEventListener("click", async () => {
  cameraStatusMsg.textContent = "";
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    cameraStatusMsg.textContent = "Live camera preview is unavailable in this browser. Use Take photo or Choose existing photo.";
    return;
  }
  try {
    liveStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
    liveVideoEl.srcObject = liveStream;
    liveWrapEl.hidden = false;
    syncPrimaryButtons(false);
  } catch {
    cameraStatusMsg.textContent = "Camera permission was denied or no camera was found. Use Take photo or Choose existing photo.";
  }
});

closeCameraBtn.addEventListener("click", () => {
  stopLiveCamera();
  syncPrimaryButtons(false);
});

snapFrameBtn.addEventListener("click", async () => {
  if (!liveVideoEl || !liveVideoEl.videoWidth || !liveVideoEl.videoHeight) {
    cameraStatusMsg.textContent = "Camera preview is still starting. Wait a second and try again.";
    return;
  }
  const frameCanvas = document.createElement("canvas");
  frameCanvas.width = liveVideoEl.videoWidth;
  frameCanvas.height = liveVideoEl.videoHeight;
  const ctx2d = frameCanvas.getContext("2d");
  if (!ctx2d) return;
  ctx2d.drawImage(liveVideoEl, 0, 0);
  const blob = await new Promise((resolve) => frameCanvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!blob) return;
  await handleSelectedPhoto(blob, "photo.jpg");
});

window.addEventListener("pagehide", stopLiveCamera);
</script>`;

  return pageFn(`Guided capture - ${visitTitle}`, body, "/visits");
}

/** Handles `/visits/:id/capture`, `POST /visits/:id/capture-check`, and `POST /visits/:id/capture-skip`. */
export const guidedCaptureRoute: RouteHandler = async (ctx) => {
  if (ctx.path[0] !== "visits" || !ctx.path[1] || ctx.path.length !== 3) return false;
  const action = ctx.path[2];
  if (action !== "capture" && action !== "capture-check" && action !== "capture-skip") return false;

  const visitId = slug(ctx.path[1]);
  if (!visitId) return false;
  const dir = findVisitDir(visitId, ctx.root, ctx.visitsDir);
  if (!dir || !existsSync(join(dir, "checklist.json"))) {
    if (ctx.method === "GET") {
      ctx.send(
        ctx.res,
        404,
        ctx.page(
          "Not found",
          drawnState("not-found", `No visit named ${escapeHtml(visitId)}.`, "It may have been renamed.", `<a class="button" href="/visits">All visits</a>`, "h1"),
        ),
      );
      return true;
    }
    ctx.json(ctx.res, 404, { error: `No visit named ${visitId}.` });
    return true;
  }

  const checklist = JSON.parse(readFileSync(join(dir, "checklist.json"), "utf8")) as Checklist;
  const { mapping } = loadConfig();
  const template = readTemplateMapping(dir);

  const computeCurrentSlots = (): CaptureSlot[] => {
    const filled = loadFilledFromDisk(dir);
    const capState = readCaptureState(dir);
    const existingFiles = listExistingPhotos(dir);
    const all = listCaptureSlots(checklist, mapping, template, filled, capState.slotOverrides, capState.skippedSlots, existingFiles);
    const reqSlots = all.filter((s) => s.required);
    return reqSlots.length > 0 ? reqSlots : all;
  };

  if (action === "capture" && ctx.method === "GET") {
    const requestedSlot = (ctx.url.searchParams.get("slot") ?? "").trim();
    const offlineActive = ctx.isOffline || !endpointFor("perceive").ok;
    const html = renderGuidedCapturePage(visitId, dir, checklist, computeCurrentSlots(), requestedSlot, offlineActive, ctx.page);
    ctx.send(ctx.res, 200, html);
    return true;
  }

  if (ctx.isDemo || isBrowserState()) {
    ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
    return true;
  }

  if (action === "capture-skip" && ctx.method === "POST") {
    let slotId = (ctx.url.searchParams.get("slot") ?? "").trim();
    try {
      const raw = (await ctx.readBody(ctx.req, 16 * 1024)).toString("utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw) as { slotId?: unknown };
        if (typeof parsed?.slotId === "string" && parsed.slotId.trim()) slotId = parsed.slotId.trim();
      }
    } catch {}
    if (!slotId) {
      ctx.json(ctx.res, 400, { error: "Choose a photo slot to skip." });
      return true;
    }
    const state = readCaptureState(dir);
    if (!state.skippedSlots.includes(slotId)) state.skippedSlots.push(slotId);
    writeCaptureState(dir, state);
    const slots = computeCurrentSlots();
    ctx.json(ctx.res, 200, {
      ok: true,
      slotId,
      slots,
      capturedCount: slots.filter((s) => s.status === "captured").length,
      totalSlots: slots.length,
    });
    return true;
  }

  if (action === "capture-check" && ctx.method === "POST") {
    const slotId = (ctx.url.searchParams.get("slot") ?? "").trim();
    const rawFilename = (ctx.url.searchParams.get("filename") ?? "photo.jpg").trim();
    const keepAnyway = ctx.url.searchParams.get("keep") === "1" || ctx.url.searchParams.get("keep") === "true";

    const currentSlots = computeCurrentSlots();
    const targetSlot = currentSlots.find((s) => s.slotId === slotId) ?? currentSlots[0];
    if (!targetSlot) {
      ctx.json(ctx.res, 400, { error: "This checklist has no photo slots." });
      return true;
    }

    const declaredLen = Number(ctx.req.headers["content-length"] || 0);
    if (declaredLen > MAX_PHOTO_BYTES) {
      ctx.req.resume();
      ctx.json(ctx.res, 413, { error: "That file is larger than 10 MB. Nothing was saved." });
      return true;
    }

    let bodyBuf: Buffer;
    try {
      bodyBuf = await ctx.readBody(ctx.req, MAX_PHOTO_BYTES, "That file is larger than 10 MB. Nothing was saved.");
    } catch (err) {
      ctx.json(ctx.res, 413, { error: (err as Error).message });
      return true;
    }

    if (bodyBuf.length === 0) {
      ctx.json(ctx.res, 400, { error: "Photo file is empty. Nothing was saved." });
      return true;
    }
    if (bodyBuf.length > MAX_PHOTO_BYTES) {
      ctx.json(ctx.res, 413, { error: "That file is larger than 10 MB. Nothing was saved." });
      return true;
    }

    const candidateSafe = safeFile(rawFilename || "photo.jpg");
    if (!IMAGE_FILE.test(candidateSafe) || !validatePhotoMagicBytes(bodyBuf, candidateSafe)) {
      ctx.json(ctx.res, 400, { error: `${candidateSafe} is not a valid photo file (jpg, png, webp, heic). Nothing was saved.` });
      return true;
    }

    let clientHint: Partial<PixelMetrics> | null = null;
    const rawHint = ctx.req.headers["x-jagro-client-metrics"];
    if (typeof rawHint === "string" && rawHint.trim()) {
      try {
        clientHint = JSON.parse(rawHint) as Partial<PixelMetrics>;
      } catch {}
    }

    // Layer 1: deterministic server pixel quality check (0 model calls).
    const pixelVerdict = analyzePhotoPixels(bodyBuf, clientHint);
    if (!keepAnyway && !pixelVerdict.passed) {
      ctx.json(ctx.res, 200, {
        ok: true,
        accepted: false,
        issue: pixelVerdict.issue,
        reason: pixelVerdict.reason,
        metrics: pixelVerdict.metrics,
        canKeepAnyway: true,
      });
      return true;
    }

    const photosDir = join(dir, "photos");
    mkdirSync(photosDir, { recursive: true });
    const existingFilled = loadFilledFromDisk(dir);
    const capState = readCaptureState(dir);
    const mergedOverrides = { ...(existingFilled?.slotOverrides ?? {}), ...capState.slotOverrides };
    const finalFile = resolveCaptureFilename(photosDir, candidateSafe, targetSlot.slotId, mergedOverrides);
    const existingImages = listExistingPhotos(dir);
    if (!existingImages.includes(finalFile) && existingImages.length >= MAX_PHOTOS_PER_VISIT) {
      ctx.json(ctx.res, 400, { error: `A visit can hold at most ${MAX_PHOTOS_PER_VISIT} photos. Nothing was saved.` });
      return true;
    }

    const destPath = join(photosDir, finalFile);
    const stem = finalFile.replace(/\.[^.]+$/, "");
    const obsPath = join(photosDir, `${stem}.observations.json`);
    const hadPhotoBefore = existsSync(destPath);
    const hadObsBefore = existsSync(obsPath);

    // Layer 2: Stage 1 `perceive` subject & legibility check (1 cached call when online; 0 calls offline).
    const canPerceiveLive = !ctx.isOffline && endpointFor("perceive").ok;
    let obs: Observations | null = null;

    if (canPerceiveLive) {
      writeFileSync(destPath, bodyBuf);
      try {
        obs = await perceive(dir, finalFile);
      } catch (err) {
        if (!keepAnyway) {
          if (!hadPhotoBefore) rmSync(destPath, { force: true });
          if (!hadObsBefore) rmSync(obsPath, { force: true });
          ctx.json(ctx.res, 200, {
            ok: true,
            accepted: false,
            issue: "service_unavailable",
            reason: `${(err as Error).message} Tap Keep anyway to save this photo to the slot.`,
            metrics: pixelVerdict.metrics,
            canKeepAnyway: true,
          });
          return true;
        }
      }
    } else {
      obs = findCachedPhotoObservations(dir, stem, bodyBuf);
    }

    if (obs && !keepAnyway) {
      const subjectVerdict = evaluateSubjectMatch(obs, targetSlot, currentSlots);
      if (!subjectVerdict.accepted) {
        if (!hadPhotoBefore) rmSync(destPath, { force: true });
        if (!hadObsBefore) rmSync(obsPath, { force: true });
        ctx.json(ctx.res, 200, {
          ok: true,
          accepted: false,
          issue: subjectVerdict.issue,
          reason: subjectVerdict.reason,
          detectedCategory: subjectVerdict.detectedCategory,
          expectedCategory: subjectVerdict.expectedCategory,
          suggestedSlot: subjectVerdict.suggestedSlot,
          metrics: pixelVerdict.metrics,
          canKeepAnyway: true,
        });
        return true;
      }
    }

    // Accepted (or Keep anyway): save photo, persist cached observations if found offline, and record slot override.
    writeFileSync(destPath, bodyBuf);
    if (obs && !existsSync(obsPath)) {
      writeFileSync(obsPath, JSON.stringify(obs, null, 2));
    }

    capState.slotOverrides[finalFile] = targetSlot.slotId;
    capState.skippedSlots = capState.skippedSlots.filter((s) => s !== targetSlot.slotId);
    writeCaptureState(dir, capState);

    await refreshFilledOnDiskIfPresent(visitId, dir, capState.slotOverrides, ctx);
    const updatedSlots = computeCurrentSlots();

    ctx.json(ctx.res, 200, {
      ok: true,
      accepted: true,
      savedFile: finalFile,
      slotId: targetSlot.slotId,
      detectedCategory: obs?.category ?? null,
      metrics: pixelVerdict.metrics,
      slots: updatedSlots,
      capturedCount: updatedSlots.filter((s) => s.status === "captured").length,
      totalSlots: updatedSlots.length,
    });
    return true;
  }

  return false;
};
