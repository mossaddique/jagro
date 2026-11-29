import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Filled } from "../../pipeline/src/types.ts";
import { findVisitDir, isBrowserState } from "./browser-state.ts";
import type { RouteHandler } from "./routes.ts";

export type VisitLocation = {
  address: string;
  lat?: number;
  lng?: number;
};

export type MapsRuntimeConfig = {
  mapsJsEnabled: boolean;
  placesEnabled: boolean;
  geocodingEnabled: boolean;
  apiKey: string;
};

const DISABLED_MAPS_CONFIG: MapsRuntimeConfig = {
  mapsJsEnabled: false,
  placesEnabled: false,
  geocodingEnabled: false,
  apiKey: "",
};

let cachedKey: string | null = null;
let cachedConfig: MapsRuntimeConfig = DISABLED_MAPS_CONFIG;
let inflightKey: string | null = null;
let inflightProbe: Promise<MapsRuntimeConfig> | null = null;

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function normalizeCoord(raw: unknown, min: number, max: number): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

function readApiKey(): string {
  return (process.env.GOOGLE_MAPS_API_KEY || "").trim();
}

function isProbingDisabled(key: string): boolean {
  if (!key) return true;
  if (process.env.JAGRO_OFFLINE === "1") return true;
  if (process.env.NODE_TEST_CONTEXT && !process.env.JAGRO_MAPS_PROBE_TEST) return true;
  return false;
}

/** Clears the cached Google Maps capability probe result (for tests). */
export function resetMapsConfigCache(): void {
  cachedKey = null;
  cachedConfig = DISABLED_MAPS_CONFIG;
  inflightKey = null;
  inflightProbe = null;
}

/** Returns the most recently probed Maps runtime config synchronously without making network calls. */
export function getCachedMapsRuntimeConfig(): MapsRuntimeConfig {
  const key = readApiKey();
  if (isProbingDisabled(key)) return DISABLED_MAPS_CONFIG;
  if (cachedKey === key) return cachedConfig;
  return DISABLED_MAPS_CONFIG;
}

async function probeGeocoding(key: string): Promise<boolean> {
  const base = process.env.JAGRO_MAPS_GEOCODE_URL || "https://maps.googleapis.com/maps/api/geocode/json";
  try {
    const res = await fetch(`${base}?latlng=52.5219,13.4132&key=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { status?: string };
    return json?.status === "OK";
  } catch {
    return false;
  }
}

async function probePlacesAutocomplete(key: string): Promise<boolean> {
  const url = process.env.JAGRO_MAPS_PLACES_URL || "https://places.googleapis.com/v1/places:autocomplete";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text",
      },
      body: JSON.stringify({ input: "Alexanderplatz Berlin" }),
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return false;
    const json = (await res.json()) as { suggestions?: unknown };
    return Array.isArray(json?.suggestions);
  } catch {
    return false;
  }
}

async function probeMapsJs(key: string): Promise<boolean> {
  if (process.env.JAGRO_MAPS_JS_OK === "1") return true;
  const base = process.env.JAGRO_MAPS_JS_URL || "https://maps.googleapis.com/maps/api/js";
  try {
    const res = await fetch(`${base}?key=${encodeURIComponent(key)}&libraries=maps,marker,places&loading=async`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return false;
    const text = await res.text();
    if (/InvalidKeyMapError|ApiNotActivatedMapError|RefererNotAllowedMapError|RequestDeniedMapError/.test(text)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Probes Google Maps API capabilities for the configured key and caches the result per key. */
export async function getMapsRuntimeConfig(): Promise<MapsRuntimeConfig> {
  const key = readApiKey();
  if (isProbingDisabled(key)) {
    cachedKey = key;
    cachedConfig = DISABLED_MAPS_CONFIG;
    return DISABLED_MAPS_CONFIG;
  }
  if (cachedKey === key) return cachedConfig;
  if (inflightProbe && inflightKey === key) return inflightProbe;

  inflightKey = key;
  inflightProbe = (async () => {
    const [geocodingEnabled, placesEnabled] = await Promise.all([
      probeGeocoding(key),
      probePlacesAutocomplete(key),
    ]);
    let mapsJsEnabled = false;
    if (process.env.JAGRO_MAPS_JS_OK === "1" || placesEnabled || geocodingEnabled) {
      mapsJsEnabled = await probeMapsJs(key);
    }
    const cfg: MapsRuntimeConfig = {
      mapsJsEnabled,
      placesEnabled,
      geocodingEnabled,
      apiKey: mapsJsEnabled ? key : "",
    };
    cachedKey = key;
    cachedConfig = cfg;
    if (inflightKey === key) {
      inflightKey = null;
      inflightProbe = null;
    }
    return cfg;
  })();
  return inflightProbe;
}

/** Normalizes a visit address or coordinate string to a single line up to 240 characters. */
export function normalizeVisitAddress(raw: unknown): string {
  if (raw == null) return "";
  return String(raw).replace(/\s+/g, " ").trim().slice(0, 240).trim();
}

function buildVisitLocation(address: string, lat?: number, lng?: number): VisitLocation {
  const loc: VisitLocation = { address };
  if (lat !== undefined) loc.lat = lat;
  if (lng !== undefined) loc.lng = lng;
  return loc;
}

function readLocationFile(dir: string): VisitLocation | null {
  const locPath = join(dir, "location.json");
  if (!existsSync(locPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(locPath, "utf8")) as { address?: unknown; lat?: unknown; lng?: unknown };
    const address = normalizeVisitAddress(parsed?.address);
    if (!address) return null;
    const lat = normalizeCoord(parsed?.lat, -90, 90);
    const lng = normalizeCoord(parsed?.lng, -180, 180);
    return buildVisitLocation(address, lat, lng);
  } catch {
    return null;
  }
}

/** Reads the visit location ({ address, lat?, lng? }) from filled data or location.json. */
export function readVisitLocation(dir: string, filled?: Filled | null): VisitLocation | null {
  const fromFilledLoc = filled?.location;
  const filledLocAddr = normalizeVisitAddress(fromFilledLoc?.address);
  if (filledLocAddr) {
    return buildVisitLocation(
      filledLocAddr,
      normalizeCoord(fromFilledLoc?.lat, -90, 90),
      normalizeCoord(fromFilledLoc?.lng, -180, 180),
    );
  }
  const fromFile = readLocationFile(dir);
  const filledAddr = normalizeVisitAddress(filled?.address);
  if (filledAddr) {
    if (fromFile && fromFile.address === filledAddr) return fromFile;
    return { address: filledAddr };
  }
  return fromFile;
}

/** Reads the visit address from filled data or location.json, returning an empty string if absent. */
export function readVisitAddress(dir: string, filled?: Filled | null): string {
  return readVisitLocation(dir, filled)?.address ?? "";
}

/** Persists or clears { address, lat, lng } in location.json and syncs filled.json when present. */
export function writeVisitLocation(
  dir: string,
  loc: { address?: unknown; lat?: unknown; lng?: unknown },
): VisitLocation | null {
  const address = normalizeVisitAddress(loc?.address);
  const locPath = join(dir, "location.json");
  const filledPath = join(dir, "filled.json");
  if (!address) {
    rmSync(locPath, { force: true });
    if (existsSync(filledPath)) {
      try {
        const filled = JSON.parse(readFileSync(filledPath, "utf8")) as Filled;
        let changed = false;
        if ("address" in filled) {
          delete filled.address;
          changed = true;
        }
        if ("location" in filled) {
          delete filled.location;
          changed = true;
        }
        if (changed) writeFileSync(filledPath, JSON.stringify(filled, null, 2));
      } catch {}
    }
    return null;
  }
  const lat = normalizeCoord(loc?.lat, -90, 90);
  const lng = normalizeCoord(loc?.lng, -180, 180);
  const saved = buildVisitLocation(address, lat, lng);
  writeFileSync(locPath, JSON.stringify(saved, null, 2));
  if (existsSync(filledPath)) {
    try {
      const filled = JSON.parse(readFileSync(filledPath, "utf8")) as Filled;
      filled.address = saved.address;
      filled.location = saved;
      writeFileSync(filledPath, JSON.stringify(filled, null, 2));
    } catch {}
  }
  return saved;
}

/** Persists or clears the visit address in location.json and syncs filled.json when present. */
export function writeVisitAddress(dir: string, rawAddress: unknown): string {
  return writeVisitLocation(dir, { address: rawAddress })?.address ?? "";
}

type AutocompleteSuggestion = {
  placeId: string;
  text: string;
  lat?: number;
  lng?: number;
};

async function fetchAssistAutocomplete(query: string, key: string): Promise<AutocompleteSuggestion[]> {
  const url = process.env.JAGRO_MAPS_PLACES_URL || "https://places.googleapis.com/v1/places:autocomplete";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text",
      },
      body: JSON.stringify({ input: query }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      suggestions?: Array<{
        placePrediction?: {
          placeId?: unknown;
          text?: { text?: unknown };
          location?: { latitude?: unknown; longitude?: unknown };
        };
      }>;
    };
    if (!Array.isArray(json?.suggestions)) return [];
    const out: AutocompleteSuggestion[] = [];
    for (const s of json.suggestions) {
      const p = s?.placePrediction;
      const text = normalizeVisitAddress(p?.text?.text);
      const placeId = typeof p?.placeId === "string" ? p.placeId.trim() : "";
      if (!text) continue;
      const lat = normalizeCoord(p?.location?.latitude, -90, 90);
      const lng = normalizeCoord(p?.location?.longitude, -180, 180);
      out.push({
        placeId,
        text,
        ...(lat !== undefined ? { lat } : {}),
        ...(lng !== undefined ? { lng } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchAssistReverse(lat: number, lng: number, key: string): Promise<string | null> {
  const base = process.env.JAGRO_MAPS_GEOCODE_URL || "https://maps.googleapis.com/maps/api/geocode/json";
  try {
    const res = await fetch(`${base}?latlng=${lat},${lng}&key=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { status?: string; results?: Array<{ formatted_address?: unknown }> };
    if (json?.status !== "OK" || !Array.isArray(json.results) || !json.results.length) return null;
    const addr = normalizeVisitAddress(json.results[0]?.formatted_address);
    return addr || null;
  } catch {
    return null;
  }
}

/** Handles PUT/POST /visits/:id/location and GET /maps-assist/* routes. */
export const locationRoute: RouteHandler = async (ctx) => {
  if (ctx.method === "GET" && ctx.path.length === 2 && ctx.path[0] === "maps-assist" && ctx.path[1] === "autocomplete") {
    const cfg = await getMapsRuntimeConfig();
    const key = cfg.apiKey || readApiKey();
    const q = (ctx.url.searchParams.get("q") ?? "").trim();
    if (!cfg.placesEnabled || !key || q.length < 2) {
      ctx.json(ctx.res, 200, { suggestions: [] });
      return true;
    }
    const suggestions = await fetchAssistAutocomplete(q, key);
    ctx.json(ctx.res, 200, { suggestions });
    return true;
  }

  if (ctx.method === "GET" && ctx.path.length === 2 && ctx.path[0] === "maps-assist" && ctx.path[1] === "reverse") {
    const cfg = await getMapsRuntimeConfig();
    const key = cfg.apiKey || readApiKey();
    const lat = normalizeCoord(ctx.url.searchParams.get("lat"), -90, 90);
    const lng = normalizeCoord(ctx.url.searchParams.get("lng"), -180, 180);
    if (!cfg.geocodingEnabled || !key || lat === undefined || lng === undefined) {
      ctx.json(ctx.res, 200, { address: null });
      return true;
    }
    const address = await fetchAssistReverse(lat, lng, key);
    if (!address) {
      ctx.json(ctx.res, 200, { address: null });
      return true;
    }
    ctx.json(ctx.res, 200, { address, lat, lng });
    return true;
  }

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
  let rawLat: unknown;
  let rawLng: unknown;
  if (ct.includes("application/json") || rawBody.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(rawBody) as { address?: unknown; lat?: unknown; lng?: unknown };
      rawAddress = parsed?.address ?? "";
      rawLat = parsed?.lat;
      rawLng = parsed?.lng;
    } catch {
      ctx.json(ctx.res, 400, { error: "Invalid JSON body." });
      return true;
    }
  } else {
    const form = new URLSearchParams(rawBody);
    rawAddress = form.get("address") ?? "";
    rawLat = form.get("lat");
    rawLng = form.get("lng");
  }
  const saved = writeVisitLocation(dir, { address: rawAddress, lat: rawLat, lng: rawLng });
  if (!saved) {
    ctx.json(ctx.res, 200, { address: "" });
    return true;
  }
  ctx.json(ctx.res, 200, saved);
  return true;
};

function mapsScriptTag(apiKey: string): string {
  return `<script src="https://maps.googleapis.com/maps/api/js?key=${escHtml(apiKey)}&libraries=maps,marker,places&loading=async" async defer></script>`;
}

/** Renders the optional visit location panel above Step 1 on /new. */
export function renderLocationPanelHtml(cfg: MapsRuntimeConfig = getCachedMapsRuntimeConfig()): string {
  const jsHead = cfg.mapsJsEnabled && cfg.apiKey ? mapsScriptTag(cfg.apiKey) : "";
  const suggestionsHtml = cfg.mapsJsEnabled
    ? `\n    <ul id="address-suggestions" role="listbox" hidden style="list-style:none;margin:var(--space-1) 0 0;padding:0;border:1px solid var(--line);border-radius:var(--radius-control);background:var(--paper)"></ul>`
    : "";
  const gmpMapHtml = cfg.mapsJsEnabled
    ? `\n  <style>#visit-gmp-map[hidden]{display:none !important}</style><gmp-map id="visit-gmp-map" map-id="DEMO_MAP_ID" zoom="15" style="height:220px;width:100%;display:block;border-radius:var(--radius-control);margin-top:var(--space-2)" hidden><gmp-advanced-marker id="visit-gmp-marker"></gmp-advanced-marker></gmp-map>`
    : "";
  return `${jsHead}<div class="panel" id="location-panel">
  <h2>Where is the visit?</h2>
  <div class="field" style="margin-bottom:var(--space-1)">
    <label for="visit-address">Address or coordinates (optional)</label>
    <div class="row" style="gap:var(--space-1);align-items:center;flex-wrap:wrap">
      <input type="text" id="visit-address" name="address" placeholder="Street, town, or coordinates" autocomplete="street-address" maxlength="240" style="flex:1 1 16rem">
      <button type="button" id="use-location-btn">Use my location</button>
    </div>${suggestionsHtml}
  </div>
  <p class="reason" id="location-status" role="status"></p>${gmpMapHtml}
  <div id="visit-map-wrap" hidden style="margin-top:var(--space-2)"><iframe id="visit-map-iframe" title="Visit location map" style="width:100%;height:220px;border:1px solid var(--line);border-radius:var(--radius-control)" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe></div>
</div>`;
}

/** Renders inline client script for autocomplete, browser geolocation, map preview, and saving the visit location. */
export function renderLocationScript(cfg: MapsRuntimeConfig = getCachedMapsRuntimeConfig()): string {
  return `const visitAddressEl = document.getElementById("visit-address");
const useLocationBtn = document.getElementById("use-location-btn");
const locationStatusEl = document.getElementById("location-status");
const visitMapWrap = document.getElementById("visit-map-wrap");
const visitMapIframe = document.getElementById("visit-map-iframe");
const suggestionsEl = document.getElementById("address-suggestions");
const gmpMapEl = document.getElementById("visit-gmp-map");
const gmpMarkerEl = document.getElementById("visit-gmp-marker");
let mapsJsActive = ${cfg.mapsJsEnabled ? "true" : "false"};
let placesAssistActive = ${cfg.placesEnabled ? "true" : "false"};
let geocodingAssistActive = ${cfg.geocodingEnabled ? "true" : "false"};
let selectedLat = null;
let selectedLng = null;
let mapDebounce = null;
let acDebounce = null;

function showKeylessEmbed(query) {
  if (!visitMapWrap || !visitMapIframe) return;
  const q = String(query || "").trim();
  if (!q) {
    visitMapWrap.hidden = true;
    visitMapIframe.removeAttribute("src");
    return;
  }
  const nextSrc = "https://maps.google.com/maps?q=" + encodeURIComponent(q) + "&z=15&output=embed";
  if (visitMapIframe.getAttribute("src") !== nextSrc) {
    visitMapIframe.src = nextSrc;
  }
  visitMapWrap.hidden = false;
}

function fallbackToKeylessEmbed() {
  mapsJsActive = false;
  if (gmpMapEl) gmpMapEl.hidden = true;
  if (suggestionsEl) {
    suggestionsEl.hidden = true;
    suggestionsEl.innerHTML = "";
  }
  const q = (selectedLat !== null && selectedLng !== null)
    ? (selectedLat.toFixed(6) + "," + selectedLng.toFixed(6))
    : (visitAddressEl ? visitAddressEl.value : "").trim();
  if (q) showKeylessEmbed(q);
}
window.gm_authFailure = () => { fallbackToKeylessEmbed(); };

function pinGmpMap(lat, lng) {
  if (!mapsJsActive || !gmpMapEl || !gmpMarkerEl) return false;
  const pos = { lat, lng };
  gmpMapEl.center = pos;
  gmpMarkerEl.position = pos;
  gmpMapEl.hidden = false;
  if (visitMapWrap) visitMapWrap.hidden = true;
  return true;
}

async function geocodeAddressClient(address) {
  const g = window.google && window.google.maps;
  if (!g || !g.Geocoder) return null;
  try {
    const geocoder = new g.Geocoder();
    const res = await geocoder.geocode({ address });
    const first = res && res.results && res.results[0];
    if (!first || !first.geometry || !first.geometry.location) return null;
    const loc = first.geometry.location;
    return { lat: loc.lat(), lng: loc.lng() };
  } catch {
    return null;
  }
}

async function updateVisibleMap(addressText, lat, lng) {
  const hasCoords = typeof lat === "number" && Number.isFinite(lat) && typeof lng === "number" && Number.isFinite(lng);
  const text = String(addressText || "").trim();
  const q = hasCoords ? (lat.toFixed(6) + "," + lng.toFixed(6)) : text;
  if (!q) {
    if (gmpMapEl) gmpMapEl.hidden = true;
    showKeylessEmbed("");
    return;
  }
  if (mapsJsActive && gmpMapEl && gmpMarkerEl) {
    if (hasCoords) {
      pinGmpMap(lat, lng);
      return;
    }
    const coords = await geocodeAddressClient(text);
    if (coords && mapsJsActive) {
      selectedLat = coords.lat;
      selectedLng = coords.lng;
      pinGmpMap(coords.lat, coords.lng);
      return;
    }
  }
  if (gmpMapEl) gmpMapEl.hidden = true;
  showKeylessEmbed(q);
}

function hideSuggestions() {
  if (!suggestionsEl) return;
  suggestionsEl.hidden = true;
  suggestionsEl.innerHTML = "";
}

async function resolveSuggestionCoords(item) {
  if (typeof item.lat === "number" && typeof item.lng === "number") {
    return { lat: item.lat, lng: item.lng };
  }
  const g = window.google && window.google.maps;
  if (item.placeId && g && g.places && g.places.Place) {
    try {
      const place = new g.places.Place({ id: item.placeId });
      await place.fetchFields({ fields: ["location"] });
      if (place.location) {
        return { lat: place.location.lat(), lng: place.location.lng() };
      }
    } catch {}
  }
  return await geocodeAddressClient(item.text);
}

function renderSuggestions(items) {
  if (!suggestionsEl || !mapsJsActive) return;
  suggestionsEl.innerHTML = "";
  if (!items || !items.length) {
    suggestionsEl.hidden = true;
    return;
  }
  for (const item of items.slice(0, 6)) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "option");
    btn.textContent = item.text;
    btn.style.cssText = "display:block;width:100%;text-align:left;padding:var(--space-1);border:0;border-bottom:1px solid var(--line);background:transparent;cursor:pointer;font:inherit";
    btn.addEventListener("click", async () => {
      if (visitAddressEl) visitAddressEl.value = item.text;
      hideSuggestions();
      const coords = await resolveSuggestionCoords(item);
      if (coords) {
        selectedLat = coords.lat;
        selectedLng = coords.lng;
      } else {
        selectedLat = null;
        selectedLng = null;
      }
      await updateVisibleMap(item.text, selectedLat, selectedLng);
    });
    li.appendChild(btn);
    suggestionsEl.appendChild(li);
  }
  suggestionsEl.hidden = false;
}

async function queryAutocomplete(q) {
  if (!mapsJsActive || !suggestionsEl) return;
  const g = window.google && window.google.maps;
  if (g && g.places && g.places.AutocompleteSuggestion) {
    try {
      const resp = await g.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: q });
      const items = (resp && resp.suggestions ? resp.suggestions : [])
        .map((s) => s.placePrediction)
        .filter(Boolean)
        .map((p) => ({
          placeId: p.placeId || "",
          text: p.text && typeof p.text.toString === "function" ? p.text.toString() : "",
        }))
        .filter((x) => x.text);
      if (items.length) {
        renderSuggestions(items);
        return;
      }
    } catch {}
  }
  if (placesAssistActive) {
    try {
      const res = await fetch("/maps-assist/autocomplete?q=" + encodeURIComponent(q));
      if (res.ok) {
        const data = await res.json();
        renderSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
        return;
      }
    } catch {}
  }
  hideSuggestions();
}

if (visitAddressEl) {
  visitAddressEl.addEventListener("input", () => {
    selectedLat = null;
    selectedLng = null;
    clearTimeout(mapDebounce);
    clearTimeout(acDebounce);
    const val = visitAddressEl.value.trim();
    if (!val) {
      hideSuggestions();
      updateVisibleMap("", null, null);
      return;
    }
    if (mapsJsActive && val.length >= 2) {
      acDebounce = setTimeout(() => { queryAutocomplete(val); }, 250);
    } else {
      hideSuggestions();
    }
    mapDebounce = setTimeout(() => { updateVisibleMap(val, null, null); }, 350);
  });
  visitAddressEl.addEventListener("change", () => {
    clearTimeout(mapDebounce);
    updateVisibleMap(visitAddressEl.value.trim(), selectedLat, selectedLng);
  });
  visitAddressEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(mapDebounce);
      hideSuggestions();
      updateVisibleMap(visitAddressEl.value.trim(), selectedLat, selectedLng);
    }
  });
}

if (useLocationBtn && visitAddressEl && locationStatusEl) {
  useLocationBtn.addEventListener("click", () => {
    if (!navigator.geolocation) {
      locationStatusEl.textContent = "Could not read your location. Type the address instead.";
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        selectedLat = pos.coords.latitude;
        selectedLng = pos.coords.longitude;
        const coordStr = selectedLat.toFixed(5) + ", " + selectedLng.toFixed(5);
        visitAddressEl.value = coordStr;
        locationStatusEl.textContent = "Coordinates added from your location.";
        await updateVisibleMap(coordStr, selectedLat, selectedLng);
        if (mapsJsActive || geocodingAssistActive) {
          let resolved = null;
          const g = window.google && window.google.maps;
          if (g && g.Geocoder) {
            try {
              const geocoder = new g.Geocoder();
              const out = await geocoder.geocode({ location: { lat: selectedLat, lng: selectedLng } });
              if (out && out.results && out.results[0] && out.results[0].formatted_address) {
                resolved = out.results[0].formatted_address;
              }
            } catch {}
          }
          if (!resolved && geocodingAssistActive) {
            try {
              const res = await fetch("/maps-assist/reverse?lat=" + encodeURIComponent(String(selectedLat)) + "&lng=" + encodeURIComponent(String(selectedLng)));
              if (res.ok) {
                const data = await res.json();
                if (data && data.address) resolved = data.address;
              }
            } catch {}
          }
          if (resolved) {
            visitAddressEl.value = resolved;
            locationStatusEl.textContent = "Address added from your location.";
          }
        }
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
  const payload = (selectedLat !== null && selectedLng !== null)
    ? { address, lat: selectedLat, lng: selectedLng }
    : { address };
  await fetch("/visits/" + encodeURIComponent(visitId) + "/location", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}`;
}

function toVisitLocation(locOrAddress: VisitLocation | string | null | undefined): VisitLocation | null {
  if (!locOrAddress) return null;
  if (typeof locOrAddress === "string") {
    const address = normalizeVisitAddress(locOrAddress);
    return address ? { address } : null;
  }
  const address = normalizeVisitAddress(locOrAddress.address);
  if (!address) return null;
  return buildVisitLocation(
    address,
    normalizeCoord(locOrAddress.lat, -90, 90),
    normalizeCoord(locOrAddress.lng, -180, 180),
  );
}

/** Renders the visit address and embedded map below the page heading when present. */
export function renderVisitAddressHeaderHtml(
  locOrAddress: VisitLocation | string | null | undefined,
  cfg: MapsRuntimeConfig = getCachedMapsRuntimeConfig(),
): string {
  const loc = toVisitLocation(locOrAddress);
  if (!loc) return "";
  const hasCoords = loc.lat !== undefined && loc.lng !== undefined;
  const query = hasCoords ? `${loc.lat!.toFixed(6)},${loc.lng!.toFixed(6)}` : loc.address;
  const embedSrc = `https://maps.google.com/maps?q=${encodeURIComponent(query)}&z=15&output=embed`;
  const iframeStyle = "width:280px;height:160px;border:1px solid var(--line);border-radius:var(--radius-control)";

  let visitMapMarkup: string;
  if (cfg.mapsJsEnabled && cfg.apiKey) {
    const centerAttr = hasCoords ? ` center="${escHtml(`${loc.lat},${loc.lng}`)}"` : "";
    const posAttr = hasCoords ? ` position="${escHtml(`${loc.lat},${loc.lng}`)}"` : "";
    const geocodeFallback = hasCoords
      ? ""
      : `if (!${JSON.stringify(hasCoords)}) { const tryGeo = async () => { const g = window.google && window.google.maps; if (!g || !g.Geocoder) return false; try { const out = await new g.Geocoder().geocode({ address: ${JSON.stringify(loc.address)} }); const f = out && out.results && out.results[0]; if (f && f.geometry && f.geometry.location) { const pos = { lat: f.geometry.location.lat(), lng: f.geometry.location.lng() }; const m = document.getElementById("visit-page-gmp-map"); const mk = document.getElementById("visit-page-gmp-marker"); if (m && mk) { m.center = pos; mk.position = pos; } return true; } } catch {} return false; }; window.addEventListener("load", () => { tryGeo(); }); }`;
    visitMapMarkup = `${mapsScriptTag(cfg.apiKey)}<style>#visit-page-gmp-map[hidden]{display:none !important}</style><gmp-map id="visit-page-gmp-map" map-id="DEMO_MAP_ID"${centerAttr} zoom="15" style="width:280px;height:160px;display:block;border-radius:var(--radius-control)"><gmp-advanced-marker id="visit-page-gmp-marker"${posAttr}></gmp-advanced-marker></gmp-map><iframe id="visit-page-map-iframe" class="visit-map-iframe" title="Visit location map" hidden style="${iframeStyle}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe><script>window.gm_authFailure = () => { const gmp = document.getElementById("visit-page-gmp-map"); const ifr = document.getElementById("visit-page-map-iframe"); if (gmp) gmp.hidden = true; if (ifr) { ifr.src = ${JSON.stringify(embedSrc)}; ifr.hidden = false; } }; ${geocodeFallback}</script>`;
  } else {
    visitMapMarkup = `<iframe class="visit-map-iframe" title="Visit location map" src="${escHtml(embedSrc)}" style="${iframeStyle}" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe>`;
  }

  return `<div class="visit-location-row" id="visit-address-block" style="display:flex;gap:var(--space-2);align-items:flex-start;flex-wrap:wrap;margin:var(--space-1) 0 var(--space-2)"><p class="muted visit-address" id="visit-address-header" style="margin:0">${escHtml(loc.address)}</p>${visitMapMarkup}</div>`;
}

/** Renders the visit address at the top of the Checklist tab when present. */
export function renderVisitAddressChecklistHtml(locOrAddress: VisitLocation | string | null | undefined): string {
  const loc = toVisitLocation(locOrAddress);
  return loc ? '<p class="muted visit-address" id="visit-address-checklist" style="margin-bottom:var(--space-2)">Visit location: <strong>' + escHtml(loc.address) + "</strong></p>" : "";
}
