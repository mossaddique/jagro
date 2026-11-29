import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { applyVerifyChecks, readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Filled } from "../../pipeline/src/types.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import { logLedgerEvent, learnMapping } from "../../pipeline/src/ledger.ts";
import { clickhouseStatus, ensureClickHouseTables, saveVisitToClickHouse } from "../../providers/src/index.ts";
import { buildBrowserStateCookie, findVisitDir, isBrowserState, readBrowserStateMap, resolveBaseFilled } from "./browser-state.ts";
import type { RouteContext } from "./routes.ts";

function sanitizeTab(raw: string | null): string {
  return raw === "checklist" || raw === "risks" || raw === "open" ? raw : "open";
}

async function syncResetOrCorrection(visitId: string, dir: string, filled: Filled, ctx: RouteContext): Promise<void> {
  if (ctx.isOffline || ctx.isDemo || ctx.isHostedDemo || isBrowserState() || !clickhouseStatus().ok) return;
  if (process.env.NODE_TEST_CONTEXT && !/(127\.0\.0\.1|localhost)/.test(process.env.CLICKHOUSE_URL || "")) return;
  try {
    let visitDate = filled.date;
    if (!visitDate) {
      try { visitDate = statSync(join(dir, "checklist.json")).mtime.toISOString().slice(0, 10); } catch {}
    }
    await ensureClickHouseTables();
    await saveVisitToClickHouse(visitId, visitDate ?? new Date().toISOString().slice(0, 10), filled);
  } catch {}
}

function applyVerifiedIfPresent(dir: string, items: Filled["items"]): void {
  const verifiedPath = join(dir, "verified.json");
  if (!existsSync(verifiedPath)) return;
  try {
    const saved = JSON.parse(readFileSync(verifiedPath, "utf8")) as { checks?: { item: string; verdict: string; reason: string }[] };
    applyVerifyChecks(items, saved.checks ?? []);
  } catch {}
}

/**
 * Interactive hosted demo handlers (Track A + browser-state mode):
 * - Conflict resolution and item correction with 0 model calls, marking status filled with "Decided by a person".
 * - 0-call Reset demo visit from filled.baseline.json or per-browser cookie state.
 */
export async function demoActionsHandler(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, path, root, visitsDir, isDemo, isHostedDemo, readBody, redirect, send, json } = ctx;

  if (path[0] !== "visits" || !path[1]) return false;
  const visitId = path[1];
  const dir = findVisitDir(visitId, root, visitsDir) ?? join(visitsDir, visitId);

  // POST /visits/:id/reset - restores filled.json from filled.baseline.json (or clears browser cookie state)
  if (method === "POST" && path.length === 3 && path[2] === "reset") {
    if (isDemo && !isHostedDemo && !isBrowserState()) {
      const msg = "This workspace is in read-only demo mode. Changes are disabled.";
      if (req.headers.accept?.includes("application/json")) {
        json(res, 403, { error: msg });
      } else {
        send(res, 403, msg, "text/plain");
      }
      return true;
    }

    if (isBrowserState()) {
      const map = readBrowserStateMap(req.headers.cookie ?? "");
      delete map[visitId];
      send(res, 303, "", "text/plain", {
        location: `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("Visit reset to baseline.")}`,
        "set-cookie": buildBrowserStateCookie(map),
      });
      return true;
    }

    const baselinePath = join(dir, "filled.baseline.json");
    const filledPath = join(dir, "filled.json");
    const seedPhotosDir = process.env.JAGRO_SEED_DIR ? join(process.env.JAGRO_SEED_DIR, visitId, "photos") : "";
    if (seedPhotosDir && existsSync(seedPhotosDir) && existsSync(join(dir, "photos"))) {
      const allowedFiles = new Set(readdirSync(seedPhotosDir));
      for (const file of readdirSync(join(dir, "photos"))) {
        if (!allowedFiles.has(file)) rmSync(join(dir, "photos", file), { force: true });
      }
    }
    if (existsSync(baselinePath)) {
      const baselineContent = readFileSync(baselinePath, "utf8");
      writeFileSync(filledPath, baselineContent);
      try {
        await syncResetOrCorrection(visitId, dir, JSON.parse(baselineContent) as Filled, ctx);
      } catch {}
      redirect(res, `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("Visit reset to baseline.")}`);
      return true;
    }

    // If baseline does not exist but we are in hosted demo or have filled.json, clear overrides
    if (existsSync(filledPath)) {
      const filled = JSON.parse(readFileSync(filledPath, "utf8")) as Filled;
      const visit = loadVisit(dir);
      const { mapping, rules } = loadConfig();
      const template = readTemplateMapping(dir);
      const { items, order, facts } = reconcile(visit, mapping, {}, template, filled.slotOverrides);
      applyVerifiedIfPresent(dir, items);
      const flags = flag(rules, { facts, photos: visit.photos, items });
      const resetFilled: Filled = {
        ...filled,
        items,
        order,
        flags,
        overrides: {},
        seenFlags: [],
      };
      writeFileSync(filledPath, JSON.stringify(resetFilled, null, 2));
      await syncResetOrCorrection(visitId, dir, resetFilled, ctx);
      redirect(res, `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("Visit reset.")}`);
      return true;
    }

    redirect(res, `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("No baseline found to reset.")}`);
    return true;
  }

  // Handle correct in hosted demo mode, stateless browser-state mode, or normal writable mode (reject in read-only demo mode)
  if (method === "POST" && path.length === 3 && path[2] === "correct") {
    if (isDemo && !isHostedDemo && !isBrowserState()) {
      const msg = "This workspace is in read-only demo mode. Changes are disabled.";
      if (req.headers.accept?.includes("application/json")) {
        json(res, 403, { error: msg });
      } else {
        send(res, 403, msg, "text/plain");
      }
      return true;
    }

    const filledPath = join(dir, "filled.json");
    const previous = isBrowserState()
      ? resolveBaseFilled(dir)
      : (existsSync(filledPath) ? (JSON.parse(readFileSync(filledPath, "utf8")) as Filled) : null);
    if (!previous) {
      redirect(res, `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("Visit is not filled yet.")}`);
      return true;
    }
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const tab = form.has("tab") ? sanitizeTab(form.get("tab")) : "";
    const item = form.get("item") ?? "";
    if (!item || !(item in previous.items)) {
      redirect(res, `/visits/${encodeURIComponent(visitId)}?notice=${encodeURIComponent("That item is not in this checklist. Nothing was changed.")}`);
      return true;
    }

    const values = form.getAll("value");
    const value = form.get("kind") === "Checkbox" ? values : values[0] ?? "";
    const phrase = form.get("phrase")?.trim() ?? "";
    const prevItem = previous.items[item];
    const overrides = { ...previous.overrides, [item]: value };

    if (isBrowserState()) {
      const map = readBrowserStateMap(req.headers.cookie ?? "");
      const cur = map[visitId] ?? {};
      map[visitId] = {
        ...cur,
        overrides: { ...(cur.overrides ?? {}), [item]: value },
      };
      const dest = tab
        ? `/visits/${encodeURIComponent(visitId)}?tab=${tab}#${encodeURIComponent(item)}`
        : `/visits/${encodeURIComponent(visitId)}#${encodeURIComponent(item)}`;
      send(res, 303, "", "text/plain", {
        location: dest,
        "set-cookie": buildBrowserStateCookie(map),
      });
      return true;
    }

    logLedgerEvent(
      {
        type: "human_correction",
        visitId,
        itemId: item,
        label: prevItem.title,
        fromStatus: prevItem.status,
        fromValue: prevItem.value,
        toValue: value,
        phrase,
        ts: new Date().toISOString(),
      },
      { syncClickHouse: !ctx.isOffline && !ctx.isDemo && !ctx.isHostedDemo },
    );

    if (phrase && value && typeof value === "string") {
      learnMapping({
        itemId: item,
        label: prevItem.title,
        phrase,
        option: value,
        visitId,
        evidenceQuote: `Learned from correction on ${visitId} (${new Date().toISOString()})`,
      });
    }

    const visit = loadVisit(dir);
    const { mapping, rules } = loadConfig();
    const template = readTemplateMapping(dir);
    const { items, order, facts } = reconcile(visit, mapping, overrides, template, previous.slotOverrides);
    applyVerifiedIfPresent(dir, items);
    const flags = flag(rules, { facts, photos: visit.photos, items });

    const updated: Filled = {
      ...previous,
      items,
      order,
      flags,
      overrides,
    };
    writeFileSync(filledPath, JSON.stringify(updated, null, 2));
    await syncResetOrCorrection(visitId, dir, updated, ctx);
    const dest = tab
      ? `/visits/${encodeURIComponent(visitId)}?tab=${tab}#${encodeURIComponent(item)}`
      : `/visits/${encodeURIComponent(visitId)}#${encodeURIComponent(item)}`;
    redirect(res, dest);
    return true;
  }

  return false;
}
