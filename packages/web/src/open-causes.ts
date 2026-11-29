import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isBrowserState, listAvailableVisitDirs, resolveBaseFilled } from "./browser-state.ts";
import { isOpen } from "./dashboard.ts";
import { type RouteContext } from "./routes.ts";
import { getLedgerDir, loadLearnedRules, undoLearnedMapping, type FirstFillEvent } from "../../pipeline/src/ledger.ts";
import type { Filled } from "../../pipeline/src/types.ts";
import { clickhouseStatus, loadOpenCausesFromClickHouse } from "../../providers/src/clickhouse.ts";

function esc(s: string) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }

export async function openCausesRoute(ctx: RouteContext): Promise<boolean> {
  const { req, res, path, method, send, page, redirect, readBody } = ctx;

  if (method === "POST" && (path[0] === "open-causes" || path[0] === "insights") && path[1] === "undo") {
    if (ctx.isDemo && !ctx.isHostedDemo) {
      send(res, 403, "This workspace is in read-only demo mode. Changes are disabled.", "text/plain");
      return true;
    }
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const id = form.get("id");
    if (id) undoLearnedMapping(id);
    redirect(res, "/insights");
    return true;
  }

  if (method === "GET" && (path[0] === "open-causes" || path[0] === "insights") && path.length === 1) {
    let causes: { itemId: string; label: string; openCount: number; totalCount: number }[] = [];
    const ch = clickhouseStatus();
    if (ch.ok) {
      try {
        causes = await loadOpenCausesFromClickHouse();
      } catch (e) {
        // fallback
      }
    }
    
    if (causes.length === 0) {
      const file = join(getLedgerDir(), "ledger.jsonl");
      if (existsSync(file)) {
        const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
        const map = new Map<string, { label: string; byVisit: Map<string, boolean> }>();
        for (const l of lines) {
          try {
            const ev = JSON.parse(l);
            if (ev.type === "first_fill") {
              const f = ev as FirstFillEvent;
              if (!map.has(f.itemId)) map.set(f.itemId, { label: f.label, byVisit: new Map() });
              const st = map.get(f.itemId)!;
              st.label = f.label || st.label;
              st.byVisit.set(f.visitId, Boolean(f.wasOpen));
            }
          } catch {}
        }
        causes = [...map.entries()].map(([itemId, st]) => {
          const openCount = [...st.byVisit.values()].filter(Boolean).length;
          return { itemId, label: st.label, openCount, totalCount: st.byVisit.size };
        }).filter(c => c.openCount > 0).sort((a, b) => b.openCount - a.openCount).slice(0, 100);
      }
    }

    if (causes.length === 0) {
      const map = new Map<string, { label: string; open: Set<string>; total: Set<string> }>();
      for (const { id: vid, dir } of listAvailableVisitDirs(ctx.root, ctx.visitsDir)) {
        const fPath = join(dir, "filled.json");
        try {
          const filled = existsSync(fPath)
            ? (JSON.parse(readFileSync(fPath, "utf8")) as Filled)
            : (isBrowserState() ? resolveBaseFilled(dir) : null);
          if (!filled) continue;
          for (const itemId of filled.order || Object.keys(filled.items || {})) {
            const it = filled.items?.[itemId];
            if (!it || it.type === "Signature") continue;
            if (!map.has(itemId)) map.set(itemId, { label: it.title, open: new Set(), total: new Set() });
            const st = map.get(itemId)!;
            st.total.add(vid);
            const wasOpen = isOpen(it);
            if (wasOpen) st.open.add(vid);
          }
        } catch {}
      }
      causes = [...map.entries()].map(([itemId, st]) => ({ itemId, label: st.label, openCount: st.open.size, totalCount: st.total.size })).filter(c => c.openCount > 0).sort((a, b) => b.openCount - a.openCount).slice(0, 100);
    }

    const rules = loadLearnedRules();
    
    const rows = causes.map(c => `<tr><td>${esc(c.label)}</td><td>${c.openCount} of ${c.totalCount} visits</td></tr>`).join("");
    const ruleRows = rules.map(r => {
      const state = r.active ? `<span class="state ok">Active</span>` : `<span class="state mild">Undone</span>`;
      const action = r.active ? `<form method="post" action="/open-causes/undo" style="display:inline"><input type="hidden" name="id" value="${esc(r.id)}"><button type="submit">Undo</button></form>` : "";
      return `<tr><td>${esc(r.phrase)} &rarr; ${esc(r.option)}</td><td><p class="reason">${esc(r.evidenceQuote)}</p></td><td>${state} ${action}</td></tr>`;
    }).join("");

    const html = `<h1>Insights</h1>
<p class="muted">Which checklist items most often stay open across your visits.</p>
<h2>Top items causing open visits</h2>
${causes.length ? `<div class="scroll"><table><thead><tr><th>Item</th><th>Frequency</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">No data yet.</p>`}
<h2>Learned term mappings</h2>
${rules.length ? `<div class="scroll"><table><thead><tr><th>Rule</th><th>Evidence</th><th>Status</th></tr></thead><tbody>${ruleRows}</tbody></table></div>` : `<p class="muted">No mappings learned yet.</p>`}`;

    send(res, 200, page("Insights", html, "/open-causes"), "text/html");
    return true;
  }

  return false;
}
