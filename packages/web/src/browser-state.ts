import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { type IncomingMessage } from "node:http";
import { basename, join } from "node:path";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { applyVerifyChecks, readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Filled, FilledItem } from "../../pipeline/src/types.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);

/** Lists visit directories readable in stateless browser-state mode without mutating disk. */
export function listAvailableVisitDirs(root: string, visitsDir: string): { id: string; dir: string }[] {
  const seen = new Set<string>();
  const out: { id: string; dir: string }[] = [];
  const addDir = (id: string, dir: string) => {
    const key = slug(id);
    if (!key || seen.has(key) || !existsSync(join(dir, "checklist.json"))) return;
    seen.add(key);
    out.push({ id: key, dir });
  };
  const scanParent = (parent: string | undefined) => {
    if (!parent || !existsSync(parent)) return;
    for (const name of readdirSync(parent).sort()) {
      addDir(name, join(parent, name));
    }
  };
  scanParent(process.env.JAGRO_SEED_DIR);
  scanParent(join(root, "seed-visits"));
  scanParent(visitsDir);
  if (isBrowserState()) {
    addDir("example", join(root, "fixtures", "visits", "v01"));
    scanParent(join(root, "evals", "visits"));
  }
  return out;
}

/** Finds a visit directory across writable workspace and read-only seed sources. */
export function findVisitDir(id: string, root: string, visitsDir: string): string | null {
  const key = slug(id);
  if (!key) return null;
  const direct = join(visitsDir, key);
  if (existsSync(join(direct, "checklist.json"))) return direct;
  for (const candidate of listAvailableVisitDirs(root, visitsDir)) {
    if (candidate.id === key || slug(basename(candidate.dir)) === key) return candidate.dir;
  }
  return null;
}

export type VisitBrowserState = {
  overrides?: Record<string, unknown>;
  seenFlags?: (number | string)[];
};

export type BrowserStateMap = Record<string, VisitBrowserState>;

export const BROWSER_COOKIE = "jagro_demo_overrides";

export const isBrowserState = (): boolean =>
  process.env.VERCEL === "1" || process.env.JAGRO_BROWSER_STATE === "1";

/** Parses per-browser demo state from the request Cookie header. */
export function readBrowserStateMap(cookieHeader = ""): BrowserStateMap {
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name !== BROWSER_COOKIE) continue;
    const raw = part.slice(idx + 1).trim();
    if (!raw) return {};
    try {
      const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as BrowserStateMap)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** Formats a Set-Cookie header value for the browser's demo state map. */
export function buildBrowserStateCookie(map: BrowserStateMap): string {
  const cleaned: BrowserStateMap = {};
  for (const [k, v] of Object.entries(map)) {
    const hasOverrides = v?.overrides && Object.keys(v.overrides).length > 0;
    const hasSeen = v?.seenFlags && v.seenFlags.length > 0;
    if (hasOverrides || hasSeen) cleaned[k] = v;
  }
  let encoded = Buffer.from(JSON.stringify(cleaned), "utf8").toString("base64url");
  if (encoded.length > 3500) {
    // Keep cookie under standard 4 KB browser limit by keeping only the most recent visits.
    const keys = Object.keys(cleaned);
    while (keys.length > 1 && encoded.length > 3500) {
      delete cleaned[keys.shift()!];
      encoded = Buffer.from(JSON.stringify(cleaned), "utf8").toString("base64url");
    }
  }
  const maxAge = Object.keys(cleaned).length === 0 ? 0 : 86400;
  return `${BROWSER_COOKIE}=${encoded}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

const baseFilledCache = new Map<string, Filled>();

/** Applies cached Stage 4 verification downgrades to newly reconciled items without mutating human decisions. */
function applyCachedVerify(dir: string, items: Record<string, FilledItem>): number {
  const verifiedPath = join(dir, "verified.json");
  if (!existsSync(verifiedPath)) return 0;
  try {
    const saved = JSON.parse(readFileSync(verifiedPath, "utf8")) as {
      checks?: { item: string; verdict: string; reason: string }[];
    };
    const filtered = (saved.checks ?? []).filter(
      (c) => !items[c.item]?.evidence.some((e) => e.type === "human"),
    );
    return applyVerifyChecks(items, filtered);
  } catch {
    return 0;
  }
}

/**
 * Loads filled.json if present on disk, or runs an in-memory offline reconcile+verify+flag pass
 * without writing to disk (used in stateless Vercel / JAGRO_BROWSER_STATE mode).
 */
export function resolveBaseFilled(dir: string): Filled | null {
  const fPath = join(dir, "filled.json");
  if (existsSync(fPath)) {
    try {
      return JSON.parse(readFileSync(fPath, "utf8")) as Filled;
    } catch {
      return null;
    }
  }
  const cached = baseFilledCache.get(dir);
  if (cached) return cached;

  const checklistPath = join(dir, "checklist.json");
  if (!existsSync(checklistPath)) return null;

  try {
    const visit = loadVisit(dir);
    const { mapping, rules } = loadConfig();
    const template = readTemplateMapping(dir);
    const { items, order, facts } = reconcile(visit, mapping, {}, template);
    const downgraded = applyCachedVerify(dir, items);
    const flags = flag(rules, { facts, photos: visit.photos, items });
    let date = new Date().toISOString().slice(0, 10);
    try {
      date = statSync(checklistPath).mtime.toISOString().slice(0, 10);
    } catch {}
    const filled: Filled = {
      visit: dir,
      checklist: visit.checklist.name ?? basename(dir),
      items,
      order,
      flags,
      overrides: {},
      date,
      stages: {
        perceive: `${visit.photos.length} photos from cache`,
        listen: visit.hasFacts ? "facts from cache" : "no transcript",
        map: template ? "template mapping from cache" : "title keywords from config/mapping.json",
        reconcile: `${order.length} items`,
        verify: downgraded ? `${downgraded} answers downgraded (from cache)` : "not run, using saved results",
        flag: `${flags.length} flags`,
      },
      usage: {
        model_calls: 0,
        search_calls: 0,
        cache_hits: visit.photos.length + (visit.hasFacts ? 1 : 0),
      },
    };
    baseFilledCache.set(dir, filled);
    return filled;
  } catch {
    return null;
  }
}

/** Applies a browser's cookie overrides/seenFlags to a base Filled object purely in memory. */
export function applyBrowserState(
  dir: string,
  visitId: string,
  baseFilled: Filled | null,
  req: IncomingMessage,
): Filled | null {
  if (!baseFilled || !isBrowserState()) return baseFilled;
  const map = readBrowserStateMap(req.headers.cookie ?? "");
  const st = map[visitId];
  if (!st) return baseFilled;

  const hasOverrides = st.overrides && Object.keys(st.overrides).length > 0;
  const hasSeen = Array.isArray(st.seenFlags);
  if (!hasOverrides && !hasSeen) return baseFilled;

  let next = baseFilled;
  if (hasOverrides) {
    const visit = loadVisit(dir);
    const { mapping, rules } = loadConfig();
    const template = readTemplateMapping(dir);
    const mergedOverrides = { ...(baseFilled.overrides ?? {}), ...st.overrides };
    const { items, order, facts } = reconcile(visit, mapping, mergedOverrides, template, baseFilled.slotOverrides);
    applyCachedVerify(dir, items);
    const flags = flag(rules, { facts, photos: visit.photos, items });
    next = {
      ...baseFilled,
      items,
      order,
      flags,
      overrides: mergedOverrides,
    };
  }
  if (hasSeen) {
    next = {
      ...next,
      seenFlags: [...new Set([...(next.seenFlags ?? []), ...(st.seenFlags ?? [])])],
    };
  }
  return next;
}
