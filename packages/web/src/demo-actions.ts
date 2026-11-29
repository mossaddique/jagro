import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { readTemplateMapping } from "../../pipeline/src/stages.ts";
import type { Filled } from "../../pipeline/src/types.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import { logLedgerEvent, learnMapping } from "../../pipeline/src/ledger.ts";
import { buildBrowserStateCookie, findVisitDir, isBrowserState, readBrowserStateMap, resolveBaseFilled } from "./browser-state.ts";
import type { RouteContext } from "./routes.ts";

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
    if (existsSync(baselinePath)) {
      const baselineContent = readFileSync(baselinePath, "utf8");
      writeFileSync(filledPath, baselineContent);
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
      send(res, 303, "", "text/plain", {
        location: `/visits/${encodeURIComponent(visitId)}#${encodeURIComponent(item)}`,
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
    const flags = flag(rules, { facts, photos: visit.photos, items });

    const updated: Filled = {
      ...previous,
      items,
      order,
      flags,
      overrides,
    };
    writeFileSync(filledPath, JSON.stringify(updated, null, 2));
    redirect(res, `/visits/${encodeURIComponent(visitId)}#${encodeURIComponent(item)}`);
    return true;
  }

  return false;
}
