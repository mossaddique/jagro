import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Filled } from "../../pipeline/src/types.ts";
import { findVisitDir, isBrowserState } from "./browser-state.ts";
import type { RouteHandler } from "./routes.ts";

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Normalizes a visit address or coordinate string to a single line up to 240 characters. */
export function normalizeVisitAddress(raw: unknown): string {
  if (raw == null) return "";
  return String(raw).replace(/\s+/g, " ").trim().slice(0, 240).trim();
}

/** Reads the visit address from filled data or location.json, returning an empty string if absent. */
export function readVisitAddress(dir: string, filled?: Filled | null): string {
  const fromFilled = normalizeVisitAddress(filled?.address);
  if (fromFilled) return fromFilled;
  const locPath = join(dir, "location.json");
  if (!existsSync(locPath)) return "";
  try {
    const parsed = JSON.parse(readFileSync(locPath, "utf8")) as { address?: unknown };
    return normalizeVisitAddress(parsed?.address);
  } catch {
    return "";
  }
}

/** Persists or clears the visit address in location.json and syncs filled.json when present. */
export function writeVisitAddress(dir: string, rawAddress: unknown): string {
  const address = normalizeVisitAddress(rawAddress);
  const locPath = join(dir, "location.json");
  const filledPath = join(dir, "filled.json");
  if (!address) {
    rmSync(locPath, { force: true });
    if (existsSync(filledPath)) {
      try {
        const filled = JSON.parse(readFileSync(filledPath, "utf8")) as Filled;
        if ("address" in filled) {
          delete filled.address;
          writeFileSync(filledPath, JSON.stringify(filled, null, 2));
        }
      } catch {}
    }
    return "";
  }
  writeFileSync(locPath, JSON.stringify({ address }, null, 2));
  if (existsSync(filledPath)) {
    try {
      const filled = JSON.parse(readFileSync(filledPath, "utf8")) as Filled;
      filled.address = address;
      writeFileSync(filledPath, JSON.stringify(filled, null, 2));
    } catch {}
  }
  return address;
}

/** Handles PUT and POST /visits/:id/location requests for saving an optional visit address. */
export const locationRoute: RouteHandler = async (ctx) => {
  if ((ctx.method !== "PUT" && ctx.method !== "POST") || ctx.path.length !== 3 || ctx.path[0] !== "visits" || ctx.path[2] !== "location") {
    return false;
  }
  if (ctx.isDemo || isBrowserState()) {
    ctx.json(ctx.res, 403, { error: "This workspace is in read-only demo mode. Changes are disabled." });
    return true;
  }
  const dir = findVisitDir(ctx.path[1], ctx.root, ctx.visitsDir);
  if (!dir) {
    ctx.json(ctx.res, 404, { error: "Visit not found." });
    return true;
  }
  let rawBody: string;
  try {
    rawBody = (await ctx.readBody(ctx.req)).toString("utf8");
  } catch {
    ctx.json(ctx.res, 413, { error: "Request body is too large." });
    return true;
  }
  const ct = (typeof ctx.req.headers["content-type"] === "string" ? ctx.req.headers["content-type"] : "").toLowerCase();
  let rawAddress: unknown = "";
  if (ct.includes("application/json") || rawBody.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawBody) as { address?: unknown };
      rawAddress = parsed?.address ?? "";
    } catch {
      ctx.json(ctx.res, 400, { error: "Invalid JSON body." });
      return true;
    }
  } else {
    const form = new URLSearchParams(rawBody);
    rawAddress = form.get("address") ?? "";
  }
  const saved = writeVisitAddress(dir, rawAddress);
  ctx.json(ctx.res, 200, { address: saved });
  return true;
};

/** Renders the optional visit location panel above Step 1 on /new. */
export function renderLocationPanelHtml(): string {
  return `<div class="panel" id="location-panel">
  <h2>Where is the visit?</h2>
  <div class="field" style="margin-bottom:var(--space-1)">
    <label for="visit-address">Address or coordinates (optional)</label>
    <div class="row" style="gap:var(--space-1);align-items:center;flex-wrap:wrap">
      <input type="text" id="visit-address" name="address" placeholder="Street, town, or coordinates" autocomplete="street-address" maxlength="240" style="flex:1 1 16rem">
      <button type="button" id="use-location-btn">Use my location</button>
    </div>
  </div>
  <p class="reason" id="location-status" role="status"></p>
</div>`;
}

/** Renders inline client script for browser geolocation and saving the visit address. */
export function renderLocationScript(): string {
  return `const visitAddressEl = document.getElementById("visit-address");
const useLocationBtn = document.getElementById("use-location-btn");
const locationStatusEl = document.getElementById("location-status");
if (useLocationBtn && visitAddressEl && locationStatusEl) {
  useLocationBtn.addEventListener("click", () => {
    if (!navigator.geolocation) {
      locationStatusEl.textContent = "Could not read your location. Type the address instead.";
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        visitAddressEl.value = pos.coords.latitude.toFixed(5) + ", " + pos.coords.longitude.toFixed(5);
        locationStatusEl.textContent = "Coordinates added from your location.";
      },
      () => {
        locationStatusEl.textContent = "Could not read your location. Type the address instead.";
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });
}
async function saveVisitLocation(visitId) {
  const address = (visitAddressEl ? visitAddressEl.value : "").trim();
  if (!address) return;
  await fetch("/visits/" + encodeURIComponent(visitId) + "/location", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
}`;
}

/** Renders the visit address below the page heading when present. */
export function renderVisitAddressHeaderHtml(address: string): string {
  return address ? '<p class="muted visit-address" id="visit-address-header">' + escHtml(address) + "</p>" : "";
}

/** Renders the visit address at the top of the Checklist tab when present. */
export function renderVisitAddressChecklistHtml(address: string): string {
  return address ? '<p class="muted visit-address" id="visit-address-checklist" style="margin-bottom:var(--space-2)">Visit location: <strong>' + escHtml(address) + "</strong></p>" : "";
}
