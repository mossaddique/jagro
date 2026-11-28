#!/usr/bin/env node
/**
 * The local workspace: a small web server with no dependencies. It lists visits, takes a
 * checklist, photos and a transcript, runs the pipeline, shows every answer beside its
 * evidence, and takes corrections. It listens on this machine only.
 *
 *   node packages/web/src/server.ts [--port 4173] [--offline]
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { partLabel } from "../../pipeline/src/checklist.ts";
import { fill } from "../../pipeline/src/fill.ts";
import type { Checklist, Evidence, Filled, FilledItem, Item } from "../../pipeline/src/types.ts";
import { endpointFor } from "../../providers/src/index.ts";
import { drawnState, WORDMARK } from "./brand.ts";
import { beforeYouLeave, dashboardHtml, designHtml, summarize, type VisitRecord } from "./dashboard.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const VISITS = join(ROOT, "data", "visits");
const MAX_UPLOAD = 15 * 1024 * 1024;
const argv = process.argv.slice(2);
const PORT = Number(argv[argv.indexOf("--port") + 1]) || Number(process.env.PORT) || 4173;
const OFFLINE = argv.includes("--offline");
// Local by default. Set HOST=0.0.0.0 only inside a container or behind your own access control: there is no sign-in.
const HOST = process.env.HOST || "127.0.0.1";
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

function visitDir(id: string): string | null {
  const dir = join(VISITS, slug(id));
  return slug(id) && existsSync(join(dir, "checklist.json")) ? dir : null;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_UPLOAD) { reject(new Error("That file is larger than 15 MB. Nothing was saved.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export function page(title: string, body: string, here = ""): string {
  // The stylesheets are inlined, so the font path in tokens.css is made absolute for this server.
  const tokens = readFileSync(join(ROOT, "design", "tokens.css"), "utf8").replace('url("fonts/', 'url("/design/fonts/');
  const link = (href: string, label: string) => `<a href="${href}"${href === here ? ' aria-current="page"' : ""}>${label}</a>`;
  const components = readFileSync(join(ROOT, "design", "components.css"), "utf8");
  return `<!doctype html><html lang="en"${OUTFIT ? ' data-type="outfit"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>
${tokens}
${components}
</style></head><body><header><div><a class="brand" href="/" aria-label="Jagro">${WORDMARK}</a><nav aria-label="Main">${link("/", "Overview")}${link("/visits", "Visits")}${link("/design", "Design system")}</nav></div></header><main>${body}
<footer>Jagro flags what should be looked at. A qualified person decides.</footer></main></body></html>`;
}

/** Every visit in the workspace, with its result when it has one. */
function loadAll(): VisitRecord[] {
  mkdirSync(VISITS, { recursive: true });
  return readdirSync(VISITS).filter((v) => existsSync(join(VISITS, v, "checklist.json"))).sort().map((id) => {
    const f = join(VISITS, id, "filled.json");
    return { id, filled: existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Filled) : null };
  });
}

function modeLine(): string {
  if (OFFLINE) return "Offline. Only saved results are used and nothing leaves this machine.";
  const ep = endpointFor("perceive");
  return ep.ok ? `Awake. Reading new photos in ${ep.mode} mode at ${new URL(ep.baseUrl).host}.` : `Models are switched off. ${ep.reason} Saved results still open.`;
}

function visitsPage(notice = ""): string {
  mkdirSync(VISITS, { recursive: true });
  const rows = readdirSync(VISITS).filter((v) => existsSync(join(VISITS, v, "checklist.json"))).sort().map((v) => {
    const f = join(VISITS, v, "filled.json");
    let state = "Not filled yet";
    if (existsSync(f)) {
      const filled = JSON.parse(readFileSync(f, "utf8")) as Filled;
      const open = Object.values(filled.items).filter((i) => i.status !== "filled" && i.type !== "Signature").length;
      state = `${Object.keys(filled.items).length - open} filled, ${open} open, ${filled.flags.length} flags`;
    }
    return `<tr><th scope="row"><a href="/visits/${esc(v)}">${esc(v)}</a></th><td>${esc(state)}</td></tr>`;
  }).join("");
  return page("Jagro visits", `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<h1>Visits</h1><p class="note">${esc(modeLine())}</p>
${rows ? `<div class="scroll"><table><thead><tr><th scope="col">Visit</th><th scope="col">State</th></tr></thead><tbody>${rows}</tbody></table></div>` : drawnState("no-visits", "No visits yet.", "Start one below, or load the seven made-up visits.")}
<h2>Start a visit</h2>
<form class="panel" id="new"><div class="field"><label for="name">Visit name</label><input type="text" id="name" name="name" required autocomplete="off"></div>
<div class="field"><label for="checklist">Checklist template (JSON)</label><input type="file" id="checklist" accept="application/json,.json" required></div>
<button class="primary" type="submit">Start visit</button> <span id="msg" role="status" class="muted"></span></form>
<form method="post" action="/examples"><button type="submit">Load the seven made-up visits</button> <span class="muted">Fictional homes with saved results. No model call.</span></form>
<script>
document.getElementById("new").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = document.getElementById("checklist").files[0];
  const res = await fetch("/visits?name=" + encodeURIComponent(document.getElementById("name").value), { method: "POST", body: await file.text() });
  const out = await res.json();
  if (res.ok) location.href = "/visits/" + out.id; else document.getElementById("msg").textContent = out.error;
});
</script>`, "/visits");
}

function evidenceHtml(e: Evidence, id: string): string {
  if (e.type === "photo" && !existsSync(join(VISITS, id, "photos", safeName(e.ref)))) return `<li class="ev"><span>Photo ${esc(e.ref)}. Read earlier, file not kept here.</span></li>`;
  if (e.type === "photo") return `<li class="ev"><a href="/visits/${esc(id)}/photos/${esc(e.ref)}"><img src="/visits/${esc(id)}/photos/${esc(e.ref)}" alt="Photo ${esc(e.ref)}" loading="lazy"></a><span>Photo ${esc(e.ref)}</span></li>`;
  if (e.type === "transcript") {
    const t = Math.floor(e.timeSeconds);
    return `<li class="ev"><span>Said at ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}: "${esc(e.quote)}"</span></li>`;
  }
  return `<li class="ev"><span>${e.type === "human" ? "Set by a person" : esc(e.ref)}</span></li>`;
}

function fixForm(id: string, itemId: string, item: FilledItem, source: Item | undefined): string {
  if (item.type === "Image" || item.type === "Signature") return "";
  const parts = source?.parts ?? [];
  let control = `<input type="text" name="value" aria-label="Answer for ${esc(item.title)}" value="${esc(typeof item.value === "string" ? item.value : "")}">`;
  if (item.type === "Radio" && parts.length) control = `<select name="value" required aria-label="Answer for ${esc(item.title)}">${item.partIds?.length ? "" : `<option value="">Choose an answer</option>`}${parts.map((p) => `<option value="${esc(p.id)}"${item.partIds?.includes(p.id) ? " selected" : ""}>${esc(partLabel(p))}</option>`).join("")}</select>`;
  if (item.type === "Checkbox" && parts.length) control = parts.map((p) => `<label><input type="checkbox" name="value" value="${esc(p.id)}"${item.partIds?.includes(p.id) ? " checked" : ""}>${esc(partLabel(p))}</label>`).join("");
  return `<form class="fix" method="post" action="/visits/${esc(id)}/correct"><input type="hidden" name="item" value="${esc(itemId)}"><input type="hidden" name="kind" value="${esc(item.type)}">${control}<button type="submit">Save answer</button></form>`;
}

function visitPage(id: string, dir: string, notice = ""): string {
  const checklist = JSON.parse(readFileSync(join(dir, "checklist.json"), "utf8")) as Checklist;
  const source = new Map(checklist.blocks.flatMap((b) => b.segments.flatMap((s) => s.items)).map((i) => [i.id, i]));
  const folder = join(dir, "photos");
  const photos = existsSync(folder) ? readdirSync(folder).filter((f) => IMAGE.test(f)).sort() : [];
  const hasTranscript = existsSync(join(dir, "transcript.json"));
  const read = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".observations.json")).length : 0;
  const filledPath = join(dir, "filled.json");
  const filled = existsSync(filledPath) ? (JSON.parse(readFileSync(filledPath, "utf8")) as Filled) : null;
  let result = `<p>Nothing filled yet. Add your photos and the transcript, then fill the checklist.</p>`;
  let band = "";
  if (filled) {
    const all = filled.order.map((k) => [k, filled.items[k]] as const);
    const open = all.filter(([, i]) => i.status !== "filled" && i.type !== "Signature");
    const count = (s: string) => all.filter(([, i]) => i.status === s).length;
    const table = (rows: typeof all, anchor: string) => `<div class="scroll"><table><thead><tr><th scope="col">Item</th><th scope="col">Answer</th><th scope="col">Status</th><th scope="col">Evidence</th></tr></thead><tbody>${rows.map(([k, i]) => {
      const value = i.value === null || (Array.isArray(i.value) && !i.value.length) ? `<span class="muted">No answer</span>` : esc(Array.isArray(i.value) ? i.value.join(", ") : i.value);
      const ev = i.evidence.length ? `<ul>${i.evidence.map((e) => evidenceHtml(e, id)).join("")}</ul>` : `<span class="muted">No evidence</span>`;
      return `<tr id="${anchor}${esc(k)}"><th scope="row">${esc(i.title)}</th><td>${value}${i.reason ? `<p class="reason">${esc(i.reason)}</p>` : ""}${fixForm(id, k, i, source.get(k))}</td><td><span class="state ${STATUS[i.status].cls}">${STATUS[i.status].word}</span></td><td>${ev}</td></tr>`;
    }).join("")}</tbody></table></div>`;
    const flags = filled.flags.map((f) => `<li><span class="state ${f.level === "high" ? "severe" : f.level === "medium" ? "mild" : "ok"}">${f.level === "high" ? "High" : f.level === "medium" ? "Medium" : "Low"}</span><div><p>${esc(f.text)}</p><ul>${f.evidence.map((e) => evidenceHtml(e, id)).join("")}</ul>${f.source ? `<p class="reason">Rule source: ${esc(f.source)}</p>` : ""}</div></li>`).join("");
    band = beforeYouLeave(filled);
    result = `<p class="muted">${count("filled")} filled, ${count("conflict")} conflict, ${count("needs human")} need a person, ${count("missing")} missing.</p>
<h2>Flags for the planner</h2>${flags ? `<ul class="flags">${flags}</ul>` : `<p class="muted">No flags.</p>`}
<h2>Needs your attention</h2>${open.length ? table(open, "open-") : `<p class="muted">Nothing left open.</p>`}
<h2>The whole checklist</h2>${table(all, "")}
<h2>How this was produced</h2><div class="panel"><ul>${Object.entries(filled.stages).map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${esc(v)}</li>`).join("")}</ul><p class="reason">Outside calls in the last run: ${filled.usage.model_calls} model, ${filled.usage.search_calls} search. <a href="/visits/${esc(id)}/filled.json">Download the filled checklist (JSON)</a></p></div>`;
  }
  return page(`Visit ${id}`, `${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}
<p><a href="/visits">All visits</a></p><h1>${esc(checklist.name ?? id)}</h1>
${band}<p class="note">${esc(modeLine())}</p>
<div class="panel"><div class="row">
<div><label for="photos">Add photos</label><input type="file" id="photos" accept="image/*" multiple></div>
<div><label for="transcript">${hasTranscript ? "Replace the transcript (JSON)" : "Add the transcript (JSON)"}</label><input type="file" id="transcript" accept="application/json,.json"></div>
<form method="post" action="/visits/${esc(id)}/fill"><button class="primary" type="submit">Fill checklist</button></form></div>
<p class="reason" id="msg" role="status">${photos.length} photo files${read > photos.length ? `, ${read} photos read earlier` : ""}, ${hasTranscript ? "transcript added" : "no transcript"}.</p>
<div class="thumbs">${photos.map((f) => `<a href="/visits/${esc(id)}/photos/${esc(f)}"><img src="/visits/${esc(id)}/photos/${esc(f)}" alt="Photo ${esc(f)}" loading="lazy"></a>`).join("")}</div></div>
${result}
<script>
const say = (t) => (document.getElementById("msg").textContent = t);
async function send(input, url) {
  for (const file of input.files) {
    say("Saving " + file.name);
    const res = await fetch(url(file), { method: "PUT", body: file });
    if (!res.ok) { say((await res.json()).error); return; }
  }
  location.reload();
}
document.getElementById("photos").addEventListener("change", (e) => send(e.target, (f) => "/visits/${esc(id)}/photos/" + encodeURIComponent(f.name)));
document.getElementById("transcript").addEventListener("change", (e) => send(e.target, () => "/visits/${esc(id)}/transcript"));
</script>`, "/visits");
}

async function runFill(dir: string, overrides: Record<string, unknown>, offline: boolean): Promise<Filled> {
  const filled = await fill(rel(dir), { offline: offline || OFFLINE, overrides });
  writeFileSync(join(dir, "filled.json"), JSON.stringify(filled, null, 2));
  return filled;
}

function send(res: ServerResponse, status: number, body: string | Buffer, type = "text/html; charset=utf-8", extra: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'", ...extra }).end(body);
}
const json = (res: ServerResponse, status: number, data: unknown) => send(res, status, JSON.stringify(data), "application/json");
const redirect = (res: ServerResponse, to: string) => send(res, 303, "", "text/plain", { location: to });

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";
  // Requests that change something must come from this page, not from another site open in the browser.
  if (method !== "GET") {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return json(res, 403, { error: "That request came from another site and was refused." });
  }
  if (method === "GET" && path.length === 0) return send(res, 200, page("Jagro overview", dashboardHtml(summarize(loadAll()), modeLine()), "/"));
  if (method === "GET" && path[0] === "design" && path.length === 1) return send(res, 200, page("Jagro design system", designHtml(readFileSync(join(ROOT, "design", "tokens.css"), "utf8")), "/design"));
  if (method === "GET" && path.join("/") === "favicon.svg") return send(res, 200, MARK_FILE, "image/svg+xml");
  if (method === "GET" && path.join("/") === "design/fonts/outfit-variable.woff2" && OUTFIT) return send(res, 200, readFileSync(join(ROOT, "design", "fonts", "outfit-variable.woff2")), "font/woff2", { "cache-control": "max-age=86400" });
  if (method === "GET" && path[0] === "visits" && path.length === 1) return send(res, 200, visitsPage(url.searchParams.get("notice") ?? ""));
  if (method === "POST" && path[0] === "examples") {
    // The made-up visits from the repository, filled from their saved results. Nothing is sent anywhere.
    const sources: [string, string][] = [["example", join(ROOT, "fixtures", "visits", "v01")]];
    const evals = join(ROOT, "evals", "visits");
    if (existsSync(evals)) for (const name of readdirSync(evals).sort()) sources.push([slug(name), join(evals, name)]);
    for (const [name, from] of sources) {
      const dir = join(VISITS, name);
      if (!existsSync(dir)) cpSync(from, dir, { recursive: true });
      if (!existsSync(join(dir, "filled.json"))) await runFill(dir, {}, true);
    }
    return redirect(res, "/");
  }
  if (method === "POST" && path[0] === "visits" && path.length === 1) {
    const id = slug(url.searchParams.get("name") ?? "");
    if (!id) return json(res, 400, { error: "Give the visit a name with letters or numbers." });
    if (existsSync(join(VISITS, id))) return json(res, 409, { error: `A visit named ${id} already exists. Nothing was changed.` });
    let checklist: Checklist;
    try { checklist = JSON.parse((await readBody(req)).toString("utf8")); } catch { return json(res, 400, { error: "That file is not valid JSON. Nothing was saved." }); }
    if (!Array.isArray(checklist?.blocks)) return json(res, 400, { error: "That file has no blocks, so it is not a checklist template. Nothing was saved." });
    mkdirSync(join(VISITS, id, "photos"), { recursive: true });
    writeFileSync(join(VISITS, id, "checklist.json"), JSON.stringify(checklist, null, 2));
    return json(res, 201, { id });
  }
  if (path[0] !== "visits" || !path[1]) return send(res, 404, page("Not found", drawnState("not-found", "Nothing at this address.", "The visit may have been renamed.", `<a class="button" href="/visits">All visits</a>`, "h1")));
  const id = slug(path[1]);
  const dir = visitDir(id);
  if (!dir) return send(res, 404, page("Not found", drawnState("not-found", `No visit named ${esc(id)}.`, "It may have been renamed.", `<a class="button" href="/visits">All visits</a>`, "h1")));

  if (method === "GET" && path.length === 2) return send(res, 200, visitPage(id, dir, url.searchParams.get("notice") ?? ""));
  if (method === "GET" && path[2] === "filled.json" && existsSync(join(dir, "filled.json"))) return send(res, 200, readFileSync(join(dir, "filled.json")), "application/json");
  if (method === "GET" && path[2] === "photos" && path[3]) {
    const file = join(dir, "photos", safeName(path[3]));
    if (!IMAGE.test(file) || !existsSync(file)) return send(res, 404, "No such photo.", "text/plain");
    return send(res, 200, readFileSync(file), TYPES[file.split(".").pop()!.toLowerCase()]);
  }
  if (method === "PUT" && path[2] === "photos" && path[3]) {
    const name = safeName(path[3]);
    if (!IMAGE.test(name)) return json(res, 400, { error: `${name} is not a photo this tool reads (jpg, png, webp, heic). Nothing was saved.` });
    mkdirSync(join(dir, "photos"), { recursive: true });
    writeFileSync(join(dir, "photos", name), await readBody(req));
    return json(res, 201, { saved: name });
  }
  if (method === "PUT" && path[2] === "transcript") {
    let t: { segments?: unknown };
    try { t = JSON.parse((await readBody(req)).toString("utf8")); } catch { return json(res, 400, { error: "That transcript is not valid JSON. Nothing was saved." }); }
    if (!Array.isArray(t?.segments)) return json(res, 400, { error: "That transcript has no segments list. Nothing was saved." });
    writeFileSync(join(dir, "transcript.json"), JSON.stringify(t, null, 2));
    // Saved facts belonged to the old transcript. They are removed so the next fill reads the new one.
    rmSync(join(dir, "facts.json"), { force: true });
    return json(res, 201, { saved: "transcript.json" });
  }
  const previous = existsSync(join(dir, "filled.json")) ? (JSON.parse(readFileSync(join(dir, "filled.json"), "utf8")) as Filled) : null;
  if (method === "POST" && path[2] === "fill") {
    try { await runFill(dir, previous?.overrides ?? {}, false); } catch (e) { return redirect(res, `/visits/${id}?notice=${encodeURIComponent(`${(e as Error).message} Your files are saved. Nothing else changed.`)}`); }
    return redirect(res, `/visits/${id}`);
  }
  if (method === "POST" && path[2] === "correct") {
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    const item = form.get("item") ?? "";
    if (!previous || !(item in previous.items)) return redirect(res, `/visits/${id}?notice=${encodeURIComponent("That item is not in this checklist. Nothing was changed.")}`);
    const values = form.getAll("value");
    const value = form.get("kind") === "Checkbox" ? values : values[0] ?? "";
    await runFill(dir, { ...previous.overrides, [item]: value }, true);
    return redirect(res, `/visits/${id}#${encodeURIComponent(item)}`);
  }
  return send(res, 405, "That action is not available here.", "text/plain");
}

createServer((req, res) => {
  handle(req, res).catch((e) => json(res, 500, { error: `${(e as Error).message}` }));
}).listen(PORT, HOST, () => console.log(`Jagro workspace at http://${HOST}:${PORT}. ${modeLine()}`));
