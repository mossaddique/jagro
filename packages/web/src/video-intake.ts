/**
 * POST /video-intake route handler and /new walkthrough video intake controls.
 * Validates mp4/mov/webm video up to 100 MB, calls Gemini video review transiently,
 * and returns transcript + moment timestamps for browser frame capture.
 */
import { extname } from "node:path";
import { analyzeWalkthroughVideo, MAX_VIDEO_BYTES } from "../../providers/src/index.ts";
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

/** Handles POST /video-intake requests without persisting uploaded video to disk. */
export async function videoIntakeRoute(ctx: RouteContext): Promise<boolean> {
  if (ctx.method !== "POST" || ctx.path.length !== 1 || ctx.path[0] !== "video-intake") {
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
    const result = await analyzeWalkthroughVideo(body, mime);
    ctx.json(ctx.res, 200, { transcript: result.transcript, moments: result.moments });
  } catch (err) {
    const message = (err as Error).message || "Could not review the walkthrough video.";
    const status = /Daily limit/i.test(message) ? 429 : 503;
    ctx.json(ctx.res, status, { error: message });
  }
  return true;
}

/** Renders the walkthrough video button and status inside Step 1 on /new. */
export function renderVideoIntakeControlsHtml(): string {
  return `<div class="row" style="margin-top:var(--space-2);align-items:center"><label for="walkthrough-video" class="button" id="add-video-btn" style="margin-bottom:0">Add a walkthrough video</label><input type="file" id="walkthrough-video" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm" class="sr-only"><span id="video-status" class="reason" role="status"></span></div>`;
}

/** Renders the client-side walkthrough video upload, frame capture, and transcript script for /new. */
export function renderVideoIntakeScript(): string {
  return `
const videoInput = document.getElementById("walkthrough-video");
const videoStatusEl = document.getElementById("video-status");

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

    const videoUrl = URL.createObjectURL(file);
    const hiddenVideo = document.createElement("video");
    hiddenVideo.muted = true;
    hiddenVideo.playsInline = true;
    hiddenVideo.preload = "auto";
    hiddenVideo.style.display = "none";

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
      const target = location.hostname.endsWith(".vercel.app") ? "/upload-proxy/video-intake" + qs : "/video-intake" + qs;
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
        await seekVideoFrame(hiddenVideo, m.timeSeconds);
        const frameFile = await captureVideoFrameFile(hiddenVideo, canvas, frameName);
        if (frameFile) capturedFiles.push(frameFile);
      }
      if (capturedFiles.length > 0) {
        addFiles(capturedFiles);
      }

      const transcriptEntries = Array.isArray(data.transcript) ? data.transcript : [];
      const transcriptLines = transcriptEntries
        .map((entry) => "[" + clientVideoClock(entry.timeSeconds) + "] " + entry.speaker + ": " + String(entry.text || "").trim())
        .filter((line) => !line.endsWith(": "));
      if (transcriptLines.length > 0) {
        const joined = transcriptLines.join("\\n");
        const existing = transcriptTextEl.value.trim();
        transcriptTextEl.value = existing ? existing + "\\n" + joined : joined;
      }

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
      URL.revokeObjectURL(videoUrl);
      hiddenVideo.remove();
      videoInput.disabled = false;
      videoInput.value = "";
    }
  });
}
`;
}
