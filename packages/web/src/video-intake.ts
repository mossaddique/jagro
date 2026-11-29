/**
 * Video intake route handlers (/video-intake, /video-intake/ask, /video-intake/:sessionId,
 * /video-intake/release) and /new walkthrough video intake + moment search UI.
 */
import { extname } from "node:path";
import {
  analyzeWalkthroughVideo,
  askWalkthroughVideo,
  MAX_VIDEO_BYTES,
  releaseWalkthroughVideo,
} from "../../providers/src/index.ts";
import { isBrowserState } from "./browser-state.ts";
import type { RouteContext } from "./routes.ts";

const EXT_TO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const CT_TO_MIME: Record<string, string> = {
  "video/mp4": "video/mp4",
  "video/quicktime": "video/quicktime",
  "video/webm": "video/webm",
};

function resolveVideoMime(filename: string, contentTypeHeader: string | undefined): string | null {
  const ext = extname(filename.trim()).toLowerCase();
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  const baseCt = (contentTypeHeader ?? "").split(";")[0].trim().toLowerCase();
  if (baseCt && CT_TO_MIME[baseCt]) return CT_TO_MIME[baseCt];
  return null;
}

function askErrorStatus(message: string): number {
  if (/Daily limit/i.test(message)) return 429;
  if (/session expired|not found/i.test(message)) return 404;
  if (/required|must be|empty|invalid/i.test(message)) return 400;
  return 503;
}

/** Handles /video-intake routes without persisting uploaded video to disk. */
export async function videoIntakeRoute(ctx: RouteContext): Promise<boolean> {
  if (ctx.path[0] !== "video-intake") {
    return false;
  }

  // POST /video-intake/ask
  if (ctx.method === "POST" && ctx.path.length === 2 && ctx.path[1] === "ask") {
    if (ctx.isDemo || isBrowserState()) {
      ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
      return true;
    }
    if (ctx.isOffline) {
      ctx.json(ctx.res, 403, { error: "Walkthrough video search is switched off in offline mode." });
      return true;
    }
    let rawBody: string;
    try {
      rawBody = (await ctx.readBody(ctx.req, 64 * 1024, "Search request is too large.")).toString("utf8");
    } catch (err) {
      ctx.json(ctx.res, 413, { error: (err as Error).message });
      return true;
    }
    let parsed: { videoSessionId?: unknown; query?: unknown };
    try {
      parsed = JSON.parse(rawBody) as { videoSessionId?: unknown; query?: unknown };
    } catch {
      ctx.json(ctx.res, 400, { error: "Invalid JSON body." });
      return true;
    }
    if (typeof parsed?.videoSessionId !== "string" || !parsed.videoSessionId.trim()) {
      ctx.json(ctx.res, 400, { error: "Video session ID is required." });
      return true;
    }
    if (typeof parsed?.query !== "string" || !parsed.query.trim()) {
      ctx.json(ctx.res, 400, { error: "Search query is required." });
      return true;
    }
    try {
      const matches = await askWalkthroughVideo(parsed.videoSessionId, parsed.query);
      ctx.json(ctx.res, 200, { matches });
    } catch (err) {
      const message = (err as Error).message || "Could not search the walkthrough video.";
      ctx.json(ctx.res, askErrorStatus(message), { error: message });
    }
    return true;
  }

  // POST /video-intake/release
  if (ctx.method === "POST" && ctx.path.length === 2 && ctx.path[1] === "release") {
    if (ctx.isDemo || isBrowserState()) {
      ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
      return true;
    }
    let sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim();
    try {
      const raw = (await ctx.readBody(ctx.req, 16 * 1024)).toString("utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw) as { videoSessionId?: unknown; sessionId?: unknown };
        if (typeof parsed?.videoSessionId === "string" && parsed.videoSessionId.trim()) {
          sessionId = parsed.videoSessionId.trim();
        } else if (typeof parsed?.sessionId === "string" && parsed.sessionId.trim()) {
          sessionId = parsed.sessionId.trim();
        }
      }
    } catch {}
    const deleted = sessionId ? await releaseWalkthroughVideo(sessionId) : false;
    ctx.json(ctx.res, 200, { deleted });
    return true;
  }

  // DELETE /video-intake/:sessionId
  if (ctx.method === "DELETE" && ctx.path.length === 2 && ctx.path[1] !== "ask" && ctx.path[1] !== "release") {
    if (ctx.isDemo || isBrowserState()) {
      ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
      return true;
    }
    const deleted = await releaseWalkthroughVideo(ctx.path[1]);
    ctx.json(ctx.res, 200, { deleted });
    return true;
  }

  // POST /video-intake
  if (ctx.method !== "POST" || ctx.path.length !== 1) {
    return false;
  }

  if (ctx.isDemo || isBrowserState()) {
    ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
    return true;
  }

  if (ctx.isOffline) {
    ctx.json(ctx.res, 403, { error: "Walkthrough video analysis is switched off in offline mode." });
    return true;
  }

  const declaredLen = Number(ctx.req.headers["content-length"] || 0);
  if (declaredLen > MAX_VIDEO_BYTES) {
    ctx.req.resume();
    ctx.json(ctx.res, 413, { error: "Walkthrough video is larger than 100 MB. Nothing was saved." });
    return true;
  }

  let body: Buffer;
  try {
    body = await ctx.readBody(ctx.req, MAX_VIDEO_BYTES, "Walkthrough video is larger than 100 MB. Nothing was saved.");
  } catch {
    ctx.json(ctx.res, 413, { error: "Walkthrough video is larger than 100 MB. Nothing was saved." });
    return true;
  }

  if (body.length === 0) {
    ctx.json(ctx.res, 400, { error: "Video file is empty. Nothing was sent." });
    return true;
  }

  const filename = ctx.url.searchParams.get("filename") ?? "";
  const ctHeader = typeof ctx.req.headers["content-type"] === "string" ? ctx.req.headers["content-type"] : undefined;
  const mime = resolveVideoMime(filename, ctHeader);
  if (!mime) {
    ctx.json(ctx.res, 415, { error: "Unsupported video format. Use mp4, mov, or webm." });
    return true;
  }

  try {
    const result = await analyzeWalkthroughVideo(body, mime, { keepRemoteFile: true });
    ctx.json(ctx.res, 200, {
      transcript: result.transcript,
      moments: result.moments,
      videoSessionId: result.videoSessionId,
    });
  } catch (err) {
    const message = (err as Error).message || "Could not review the walkthrough video.";
    const status = /Daily limit/i.test(message) ? 429 : 503;
    ctx.json(ctx.res, status, { error: message });
  }
  return true;
}

/** Renders the walkthrough video button, player, and moment search panel inside Step 1 on /new. */
export function renderVideoIntakeControlsHtml(): string {
  return `<div class="row" style="margin-top:var(--space-2);align-items:center"><label for="walkthrough-video" class="button" id="add-video-btn" style="margin-bottom:0">Add a walkthrough video</label><input type="file" id="walkthrough-video" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm" class="sr-only"><span id="video-status" class="reason" role="status"></span></div><video id="walkthrough-player" controls playsInline hidden style="width:100%;max-height:260px;border-radius:var(--radius-control);margin-top:var(--space-2)"></video><div id="video-finder" hidden style="margin-top:var(--space-2)"><label for="video-search-input" style="font-weight:700;display:block;margin-bottom:var(--space-1)">Find a moment in the video</label><input type="search" id="video-search-input" placeholder="Search spoken words or scenes (e.g. meter cabinet)" style="width:100%"><div id="video-search-status" class="reason" role="status" style="margin-top:var(--space-1)"></div><div id="video-search-results" style="margin-top:var(--space-1)"></div></div>`;
}

/** Renders the client-side walkthrough video upload, frame capture, and moment search script for /new. */
export function renderVideoIntakeScript(): string {
  return `
const videoInput = document.getElementById("walkthrough-video");
const videoStatusEl = document.getElementById("video-status");
const walkthroughPlayer = document.getElementById("walkthrough-player");
const videoFinderEl = document.getElementById("video-finder");
const videoSearchInput = document.getElementById("video-search-input");
const videoSearchStatusEl = document.getElementById("video-search-status");
const videoSearchResultsEl = document.getElementById("video-search-results");

let currentVideoSessionId = "";
let currentVideoUrl = "";
let thumbVideo = null;
let analyzedMoments = [];
let analyzedTranscript = [];
const thumbCache = new Map();
let thumbLock = Promise.resolve();
let videoSearchRenderToken = 0;

function videoEndpoint(path) {
  return location.hostname.endsWith(".vercel.app") ? "/upload-proxy" + path : path;
}

function withThumbVideoLock(fn) {
  const next = thumbLock.then(fn, fn);
  thumbLock = next.catch(() => {});
  return next;
}

async function releaseWalkthroughVideoSession() {
  if (!currentVideoSessionId) return;
  const sid = currentVideoSessionId;
  currentVideoSessionId = "";
  try {
    await fetch(videoEndpoint("/video-intake/" + encodeURIComponent(sid)), { method: "DELETE" });
  } catch {}
}

window.addEventListener("pagehide", () => {
  if (currentVideoSessionId) {
    const sid = currentVideoSessionId;
    currentVideoSessionId = "";
    try {
      fetch(videoEndpoint("/video-intake/release"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoSessionId: sid }),
        keepalive: true,
      }).catch(() => {});
    } catch {}
  }
  if (currentVideoUrl) {
    URL.revokeObjectURL(currentVideoUrl);
    currentVideoUrl = "";
  }
});

function resolveClientVideoMime(file) {
  const name = String(file?.name || "").toLowerCase();
  if (name.endsWith(".mp4")) return "video/mp4";
  if (name.endsWith(".mov")) return "video/quicktime";
  if (name.endsWith(".webm")) return "video/webm";
  const base = String(file?.type || "").split(";")[0].trim().toLowerCase();
  if (base === "video/mp4" || base === "video/quicktime" || base === "video/webm") return base;
  return null;
}

function clientVideoClock(timeSeconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(timeSeconds) ? timeSeconds : 0));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function clientVideoFrameFilename(subject, timeSeconds, duplicateIndex) {
  const baseSlug = String(subject || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "frame";
  const total = Math.max(0, Math.floor(Number.isFinite(timeSeconds) ? timeSeconds : 0));
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, "0");
  const dupPart = duplicateIndex > 0 ? "-" + (duplicateIndex + 1) : "";
  return baseSlug + dupPart + "-video-" + mins + "m" + secs + "s.jpg";
}

function loadVideoMetadata(videoEl, url) {
  return new Promise((resolve, reject) => {
    const onReady = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); reject(new Error("Could not read this video file in the browser.")); };
    const cleanup = () => {
      videoEl.removeEventListener("loadeddata", onReady);
      videoEl.removeEventListener("error", onErr);
    };
    videoEl.addEventListener("loadeddata", onReady);
    videoEl.addEventListener("error", onErr);
    videoEl.src = url;
    videoEl.load();
  });
}

function seekVideoFrame(videoEl, timeSeconds) {
  const maxTime = Number.isFinite(videoEl.duration) && videoEl.duration > 0.05 ? videoEl.duration - 0.05 : 0;
  const target = Math.min(Math.max(0, Number(timeSeconds) || 0), maxTime);
  if (Math.abs(videoEl.currentTime - target) < 0.01 && videoEl.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      videoEl.removeEventListener("seeked", finish);
      resolve();
    };
    const timer = setTimeout(finish, 4000);
    videoEl.addEventListener("seeked", finish);
    videoEl.currentTime = target;
  });
}

function captureVideoFrameFile(videoEl, canvas, filename) {
  return new Promise((resolve) => {
    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 360;
    const scale = vw > 1920 ? 1920 / vw : 1;
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) { resolve(null); return; }
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) { resolve(null); return; }
      resolve(new File([blob], filename, { type: "image/jpeg" }));
    }, "image/jpeg", 0.88);
  });
}

function getThumbDataUrl(timeSeconds) {
  const rounded = Math.round(Math.max(0, Number(timeSeconds) || 0));
  const key = String(rounded);
  if (thumbCache.has(key)) return Promise.resolve(thumbCache.get(key));
  return withThumbVideoLock(async () => {
    if (thumbCache.has(key)) return thumbCache.get(key);
    if (!thumbVideo) return "";
    await seekVideoFrame(thumbVideo, timeSeconds);
    const canvas = document.createElement("canvas");
    const vw = thumbVideo.videoWidth || 640;
    const vh = thumbVideo.videoHeight || 360;
    canvas.width = 192;
    canvas.height = Math.max(1, Math.round((192 * vh) / vw));
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(thumbVideo, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
    thumbCache.set(key, dataUrl);
    return dataUrl;
  });
}

function jumpWalkthroughPlayer(timeSeconds) {
  if (!walkthroughPlayer) return;
  const maxTime = Number.isFinite(walkthroughPlayer.duration) && walkthroughPlayer.duration > 0.05
    ? walkthroughPlayer.duration - 0.05
    : Number.POSITIVE_INFINITY;
  const clampedTime = Math.min(Math.max(0, Number(timeSeconds) || 0), maxTime);
  walkthroughPlayer.currentTime = clampedTime;
  walkthroughPlayer.play().catch(() => {});
}

async function addVideoSearchMomentAsPhoto(item, btn) {
  if (!thumbVideo) return;
  const clock = clientVideoClock(item.timeSeconds);
  if (btn) btn.disabled = true;
  try {
    const frameFile = await withThumbVideoLock(async () => {
      if (!thumbVideo) return null;
      let dupIdx = 0;
      const subj = item.subject || "video-moment";
      while (pickedFiles.some((f) => f.name === clientVideoFrameFilename(subj, item.timeSeconds, dupIdx))) {
        dupIdx += 1;
      }
      const frameName = clientVideoFrameFilename(subj, item.timeSeconds, dupIdx);
      await seekVideoFrame(thumbVideo, item.timeSeconds);
      const canvas = document.createElement("canvas");
      return captureVideoFrameFile(thumbVideo, canvas, frameName);
    });
    if (frameFile) {
      addFiles([frameFile]);
      if (videoSearchStatusEl) {
        videoSearchStatusEl.textContent = "Added photo from " + clock + ".";
      }
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderVideoResultCards(items) {
  if (!videoSearchResultsEl) return;
  videoSearchResultsEl.innerHTML = "";
  const token = ++videoSearchRenderToken;
  const thumbTargets = [];

  for (const item of items) {
    const card = document.createElement("div");
    card.className = "video-result-card";
    card.style.cssText = "display:flex;align-items:center;gap:var(--space-2);padding:var(--space-1);border:1px solid var(--line);border-radius:var(--radius-control);background:var(--paper);margin-bottom:var(--space-1)";

    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "video-result-jump";
    jumpBtn.style.cssText = "flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:var(--space-2);text-align:left;background:none;border:0;padding:0;font-weight:400;justify-content:flex-start";
    jumpBtn.addEventListener("click", () => jumpWalkthroughPlayer(item.timeSeconds));

    const img = document.createElement("img");
    img.className = "video-result-thumb";
    img.width = 96;
    img.height = 54;
    img.alt = "Video frame at " + clientVideoClock(item.timeSeconds);
    img.style.cssText = "object-fit:cover;border-radius:4px;flex:none;background:var(--surface)";
    const roundedKey = String(Math.round(Math.max(0, Number(item.timeSeconds) || 0)));
    if (thumbCache.has(roundedKey)) {
      img.src = thumbCache.get(roundedKey);
    } else {
      thumbTargets.push({ img, timeSeconds: item.timeSeconds });
    }

    const labelSpan = document.createElement("span");
    labelSpan.style.cssText = "min-width:0;overflow-wrap:anywhere";
    const timeStrong = document.createElement("strong");
    timeStrong.textContent = clientVideoClock(item.timeSeconds);
    labelSpan.appendChild(timeStrong);
    labelSpan.appendChild(document.createTextNode(" " + item.text));

    jumpBtn.appendChild(img);
    jumpBtn.appendChild(labelSpan);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "video-result-add";
    addBtn.textContent = "Add as photo";
    addBtn.style.cssText = "flex:none;white-space:nowrap";
    addBtn.addEventListener("click", () => { void addVideoSearchMomentAsPhoto(item, addBtn); });

    card.appendChild(jumpBtn);
    card.appendChild(addBtn);
    videoSearchResultsEl.appendChild(card);
  }

  if (thumbTargets.length > 0) {
    (async () => {
      for (const target of thumbTargets) {
        if (token !== videoSearchRenderToken) return;
        const dataUrl = await getThumbDataUrl(target.timeSeconds);
        if (token !== videoSearchRenderToken) return;
        if (dataUrl) target.img.src = dataUrl;
      }
    })();
  }
}

async function askVideoMoments(query) {
  if (!videoSearchStatusEl || !videoSearchResultsEl) return;
  const trimmed = String(query || "").trim();
  if (!trimmed) return;
  if (!currentVideoSessionId) {
    videoSearchStatusEl.textContent = "Video search session expired. Add the video again to search.";
    return;
  }
  const askBtn = document.getElementById("ask-video-btn");
  if (askBtn) askBtn.disabled = true;
  videoSearchStatusEl.textContent = "Asking the video...";
  try {
    const res = await fetch(videoEndpoint("/video-intake/ask"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoSessionId: currentVideoSessionId, query: trimmed }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      videoSearchStatusEl.textContent = data.error || "Could not search the video.";
      if (askBtn) askBtn.disabled = false;
      return;
    }
    const matches = Array.isArray(data.matches) ? data.matches.slice(0, 5) : [];
    if (matches.length === 0) {
      videoSearchStatusEl.textContent = "No matching moments found in the video.";
      videoSearchResultsEl.innerHTML = "";
      return;
    }
    videoSearchStatusEl.textContent = "Found " + matches.length + (matches.length === 1 ? " moment" : " moments") + " in the video.";
    renderVideoResultCards(
      matches.map((m) => ({
        timeSeconds: m.timeSeconds,
        text: String(m.reason || "").trim(),
        subject: trimmed,
      })),
    );
  } catch {
    videoSearchStatusEl.textContent = "Could not reach the video search service.";
    if (askBtn) askBtn.disabled = false;
  }
}

function updateVideoSearchResults() {
  if (!videoSearchInput || !videoSearchResultsEl || !videoSearchStatusEl) return;
  const q = videoSearchInput.value.trim().toLowerCase();
  if (!q) {
    videoSearchStatusEl.textContent = analyzedMoments.length
      ? "Showing " + analyzedMoments.length + (analyzedMoments.length === 1 ? " key moment" : " key moments") + " from the video."
      : "";
    renderVideoResultCards(
      analyzedMoments.map((m) => ({
        timeSeconds: m.timeSeconds,
        text: (m.subject ? m.subject + ": " : "") + m.reason,
        subject: m.subject || "moment",
      })),
    );
    return;
  }

  const matched = [];
  for (const m of analyzedMoments) {
    const haystack = (String(m.subject || "") + " " + String(m.reason || "")).toLowerCase();
    if (haystack.includes(q)) {
      matched.push({
        timeSeconds: m.timeSeconds,
        text: (m.subject ? m.subject + ": " : "") + m.reason,
        subject: m.subject || "moment",
      });
    }
  }
  for (const t of analyzedTranscript) {
    const haystack = (String(t.speaker || "") + " " + String(t.text || "")).toLowerCase();
    if (haystack.includes(q)) {
      matched.push({
        timeSeconds: t.timeSeconds,
        text: (t.speaker || "Unknown") + ': "' + String(t.text || "").trim() + '"',
        subject: "transcript-moment",
      });
    }
  }

  if (matched.length > 0) {
    videoSearchStatusEl.textContent = matched.length + (matched.length === 1 ? " text match" : " text matches") + ".";
    renderVideoResultCards(matched);
    return;
  }

  videoSearchRenderToken += 1;
  videoSearchStatusEl.textContent = "";
  videoSearchResultsEl.innerHTML = "";
  const emptyMsg = document.createElement("span");
  emptyMsg.className = "reason";
  emptyMsg.textContent = "No text match yet. ";
  emptyMsg.style.marginRight = "var(--space-1)";
  const askBtn = document.createElement("button");
  askBtn.type = "button";
  askBtn.id = "ask-video-btn";
  askBtn.textContent = "Ask the video";
  askBtn.addEventListener("click", () => { void askVideoMoments(videoSearchInput.value); });
  videoSearchResultsEl.appendChild(emptyMsg);
  videoSearchResultsEl.appendChild(askBtn);
}

if (videoSearchInput) {
  videoSearchInput.addEventListener("input", updateVideoSearchResults);
  videoSearchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const askBtn = document.getElementById("ask-video-btn");
      if (askBtn && !askBtn.disabled) {
        askBtn.click();
      }
    }
  });
}

if (videoInput) {
  videoInput.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const mime = resolveClientVideoMime(file);
    if (!mime) {
      videoStatusEl.textContent = "Unsupported video format. Use mp4, mov, or webm.";
      videoInput.value = "";
      return;
    }
    if (file.size === 0) {
      videoStatusEl.textContent = "Video file is empty. Nothing was sent.";
      videoInput.value = "";
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      videoStatusEl.textContent = "Walkthrough video is larger than 100 MB. Nothing was sent.";
      videoInput.value = "";
      return;
    }

    await releaseWalkthroughVideoSession();
    if (currentVideoUrl) {
      URL.revokeObjectURL(currentVideoUrl);
      currentVideoUrl = "";
    }
    if (thumbVideo) {
      thumbVideo.remove();
      thumbVideo = null;
    }
    thumbCache.clear();
    analyzedMoments = [];
    analyzedTranscript = [];
    if (walkthroughPlayer) {
      walkthroughPlayer.hidden = true;
      walkthroughPlayer.removeAttribute("src");
    }
    if (videoFinderEl) videoFinderEl.hidden = true;
    if (videoSearchInput) videoSearchInput.value = "";
    if (videoSearchStatusEl) videoSearchStatusEl.textContent = "";
    if (videoSearchResultsEl) videoSearchResultsEl.innerHTML = "";

    const videoUrl = URL.createObjectURL(file);
    const hiddenVideo = document.createElement("video");
    hiddenVideo.muted = true;
    hiddenVideo.playsInline = true;
    hiddenVideo.preload = "auto";
    hiddenVideo.style.display = "none";

    let keepLocalVideo = false;
    videoInput.disabled = true;
    try {
      await loadVideoMetadata(hiddenVideo, videoUrl);
      if (!Number.isFinite(hiddenVideo.duration) || hiddenVideo.duration <= 0) {
        videoStatusEl.textContent = "Could not read video length. Nothing was sent.";
        return;
      }
      if (hiddenVideo.duration > 180.5) {
        videoStatusEl.textContent = "Walkthrough videos can be at most 3 minutes long. Nothing was sent.";
        return;
      }

      videoStatusEl.textContent = "Watching your video";
      const qs = "?filename=" + encodeURIComponent(file.name);
      const target = videoEndpoint("/video-intake" + qs);
      const res = await fetch(target, {
        method: "POST",
        headers: { "content-type": mime },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        videoStatusEl.textContent = data.error || "Could not review the walkthrough video.";
        return;
      }

      const moments = Array.isArray(data.moments) ? data.moments : [];
      const transcriptEntries = Array.isArray(data.transcript) ? data.transcript : [];
      currentVideoSessionId = typeof data.videoSessionId === "string" ? data.videoSessionId : "";
      analyzedMoments = moments;
      analyzedTranscript = transcriptEntries;
      keepLocalVideo = true;
      currentVideoUrl = videoUrl;
      thumbVideo = hiddenVideo;

      const availableSlots = Math.max(0, 15 - pickedFiles.length);
      const toCapture = moments.slice(0, availableSlots);
      const canvas = document.createElement("canvas");
      const capturedFiles = [];
      const nameCounts = new Map();

      for (const m of toCapture) {
        const key = clientVideoFrameFilename(m.subject, m.timeSeconds, 0);
        const dupIdx = nameCounts.get(key) || 0;
        nameCounts.set(key, dupIdx + 1);
        const frameName = clientVideoFrameFilename(m.subject, m.timeSeconds, dupIdx);
        await withThumbVideoLock(async () => {
          await seekVideoFrame(hiddenVideo, m.timeSeconds);
          const frameFile = await captureVideoFrameFile(hiddenVideo, canvas, frameName);
          if (frameFile) capturedFiles.push(frameFile);
        });
      }
      if (capturedFiles.length > 0) {
        addFiles(capturedFiles);
      }

      const transcriptLines = transcriptEntries
        .map((entry) => "[" + clientVideoClock(entry.timeSeconds) + "] " + entry.speaker + ": " + String(entry.text || "").trim())
        .filter((line) => !line.endsWith(": "));
      if (transcriptLines.length > 0) {
        const joined = transcriptLines.join("\\n");
        const existing = transcriptTextEl.value.trim();
        transcriptTextEl.value = existing ? existing + "\\n" + joined : joined;
      }

      if (walkthroughPlayer) {
        walkthroughPlayer.src = videoUrl;
        walkthroughPlayer.hidden = false;
      }
      if (videoFinderEl) {
        videoFinderEl.hidden = false;
      }
      updateVideoSearchResults();

      if (capturedFiles.length > 0 && transcriptLines.length > 0) {
        videoStatusEl.textContent = "Added " + capturedFiles.length + (capturedFiles.length === 1 ? " frame" : " frames") + " and transcript. You can edit it below.";
      } else if (capturedFiles.length > 0) {
        videoStatusEl.textContent = "Added " + capturedFiles.length + (capturedFiles.length === 1 ? " frame" : " frames") + " from the video.";
      } else if (transcriptLines.length > 0) {
        videoStatusEl.textContent = "Transcript added from the video. You can edit it below.";
      } else {
        videoStatusEl.textContent = "No clear frames or speech were found in the video.";
      }
    } catch (err) {
      videoStatusEl.textContent = err && err.message ? err.message : "Could not review the walkthrough video.";
    } finally {
      if (!keepLocalVideo) {
        URL.revokeObjectURL(videoUrl);
        hiddenVideo.remove();
      }
      videoInput.disabled = false;
      videoInput.value = "";
    }
  });
}
`;
}
