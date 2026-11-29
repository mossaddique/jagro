import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { getSessionSecret, verifySession, signSession, vonageSmsStatus, sendSms, clickhouseStatus, saveVisitToClickHouse } from "../../providers/src/index.ts";
import { isBrowserState, findVisitDir } from "./browser-state.ts";
import { PUBLIC_ROUTES, WORKSPACE_ROUTES, type RouteContext } from "./routes.ts";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { readTemplateMapping, perceive, verify, applyVerifyChecks } from "../../pipeline/src/stages.ts";
import { WORDMARK, drawnState } from "./brand.ts";
import type { FilledItem } from "../../pipeline/src/types.ts";

export type UploadTokenPayload = {
  visitId: string;
  slotId: string;
  nonce: string;
  exp: number;
};

type TokenStore = {
  usedNonces: string[];
  tokens: Record<string, UploadTokenPayload>;
};

function readTokenStore(dataDir: string): TokenStore {
  const p = join(dataDir, "upload-tokens.json");
  if (!existsSync(p)) return { usedNonces: [], tokens: {} };
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    if (Array.isArray(parsed)) return { usedNonces: parsed, tokens: {} };
    return {
      usedNonces: Array.isArray(parsed?.usedNonces) ? parsed.usedNonces : [],
      tokens: parsed?.tokens && typeof parsed.tokens === "object" ? parsed.tokens : {},
    };
  } catch {
    return { usedNonces: [], tokens: {} };
  }
}

function writeTokenStore(dataDir: string, store: TokenStore): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "upload-tokens.json"), JSON.stringify(store, null, 2));
}

function consumeNonce(dataDir: string, nonce: string): void {
  const store = readTokenStore(dataDir);
  if (!store.usedNonces.includes(nonce)) store.usedNonces.push(nonce);
  writeTokenStore(dataDir, store);
}

function createShortUploadToken(dataDir: string, payload: UploadTokenPayload): string {
  const shortId = randomBytes(16).toString("base64url");
  const store = readTokenStore(dataDir);
  store.tokens[shortId] = payload;
  writeTokenStore(dataDir, store);
  const sig = createHmac("sha256", getSessionSecret()).update(shortId).digest("base64url").slice(0, 22);
  return `${shortId}.${sig}`;
}

function resolveUploadToken(dataDir: string, token: string): { status: 200; payload: UploadTokenPayload } | { status: 403 | 410; reason: string } {
  const secret = getSessionSecret();
  const fullPayload = verifySession<UploadTokenPayload>(token, secret);
  if (fullPayload) {
    if (Date.now() > fullPayload.exp) return { status: 410, reason: "expired" };
    const store = readTokenStore(dataDir);
    if (store.usedNonces.includes(fullPayload.nonce)) return { status: 410, reason: "used" };
    return { status: 200, payload: fullPayload };
  }

  const parts = token.split(".");
  if (parts.length !== 2) return { status: 403, reason: "invalid" };
  const [part0, sig] = parts;

  // Check signed short-id token in store
  const expectedShortSig = createHmac("sha256", secret).update(part0).digest("base64url").slice(0, 22);
  const sigBuf = Buffer.from(sig, "utf8");
  const expShortBuf = Buffer.from(expectedShortSig, "utf8");
  if (sigBuf.length === expShortBuf.length && timingSafeEqual(sigBuf, expShortBuf)) {
    const store = readTokenStore(dataDir);
    const stored = store.tokens[part0];
    if (!stored) return { status: 403, reason: "invalid" };
    if (Date.now() > stored.exp) return { status: 410, reason: "expired" };
    if (store.usedNonces.includes(stored.nonce)) return { status: 410, reason: "used" };
    return { status: 200, payload: stored };
  }

  // Check expired legacy signSession token so expired returns 410 rather than 403
  try {
    const expectedFullSig = createHmac("sha256", secret).update(part0).digest("base64url");
    const expFullBuf = Buffer.from(expectedFullSig, "utf8");
    if (sigBuf.length === expFullBuf.length && timingSafeEqual(sigBuf, expFullBuf)) {
      const parsed = JSON.parse(Buffer.from(part0, "base64url").toString("utf8"));
      if (parsed && typeof parsed === "object" && parsed.exp && Date.now() > parsed.exp) {
        return { status: 410, reason: "expired" };
      }
    }
  } catch {}

  return { status: 403, reason: "invalid" };
}

function checkMagicBytes(buffer: Buffer, filename: string): boolean {
  const ext = extname(filename).toLowerCase();
  if (buffer.length < 12) return false;
  
  const isJpeg = ext === ".jpg" || ext === ".jpeg";
  if (isJpeg && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  
  const isPng = ext === ".png";
  if (isPng && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) return true;
  
  const isWebp = ext === ".webp";
  if (isWebp && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return true;
  
  const isHeic = ext === ".heic";
  if (isHeic) {
    const ftyp = buffer.toString("ascii", 4, 8);
    const brand = buffer.toString("ascii", 8, 12);
    if (ftyp === "ftyp" && ["heic", "heix", "mif1", "msf1"].includes(brand)) return true;
  }
  
  return false;
}

const parseMultipartFormData = (body: Buffer, boundary: string): { filename?: string; content?: Buffer } => {
  const boundaryBytes = Buffer.from(`--${boundary}`);
  let start = body.indexOf(boundaryBytes);
  if (start === -1) return {};
  start += boundaryBytes.length;
  
  while (start < body.length) {
    const end = body.indexOf(boundaryBytes, start);
    if (end === -1) break;
    
    const part = body.subarray(start, end - 2);
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd !== -1) {
      const header = part.subarray(0, headerEnd).toString("utf8");
      const content = part.subarray(headerEnd + 4);
      const filenameMatch = header.match(/filename="([^"]+)"/);
      if (filenameMatch) {
        return { filename: filenameMatch[1], content };
      }
    }
    start = end + boundaryBytes.length;
  }
  return {};
};

function pageUpload(title: string, body: string, root: string): string {
  const tokens = readFileSync(join(root, "design", "tokens.css"), "utf8").replace(/url\("fonts\//g, 'url("/design/fonts/');
  const components = readFileSync(join(root, "design", "components.css"), "utf8");
  const outfit = process.env.JAGRO_TYPE === "outfit" && existsSync(join(root, "design", "fonts", "outfit-variable.woff2"));
  const safe = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"${outfit ? ' data-type="outfit"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safe(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><style>
${tokens}
${components}
</style></head><body><header><div><span class="brand" aria-label="Jagro">${WORDMARK}</span></div></header><main>${body}<footer>Jagro flags what should be looked at. A qualified person decides.</footer></main></body></html>`;
}

function externalOrigin(ctx: RouteContext): string {
  const forwardedProto = ctx.req.headers["x-forwarded-proto"];
  const host = ctx.req.headers.host || ctx.url.host || "localhost";
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)?.split(",")[0].trim()
    || (host.endsWith(".beam.cloud") ? "https" : ctx.url.protocol.replace(":", "") || "http");
  return `${proto}://${host}`;
}

function safeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

PUBLIC_ROUTES.push(async (ctx) => {
  if (ctx.path[0] !== "u" || !ctx.path[1]) return false;
  const token = ctx.path[1];
  const htmlPage = (t: string, b: string) => pageUpload(t, b, ctx.root);

  const resolved = resolveUploadToken(ctx.dataDir, token);
  if (resolved.status === 410) {
    const title = resolved.reason === "used" ? "Already used" : "Link expired";
    const msg = resolved.reason === "used" ? "This upload link has already been used." : "This upload link has expired.";
    ctx.send(ctx.res, 410, htmlPage(title, `<h1>${title}</h1><p>${msg}</p>`));
    return true;
  }
  if (resolved.status === 403) {
    ctx.send(ctx.res, 403, htmlPage("Forbidden", "<h1>Forbidden</h1><p>Invalid or tampered upload link.</p>"));
    return true;
  }
  const payload = resolved.payload;
  
  if (ctx.method === "GET") {
    let slotName = payload.slotId;
    try {
      const dir = findVisitDir(payload.visitId, ctx.root, ctx.visitsDir) ?? join(ctx.visitsDir, payload.visitId);
      const chkPath = join(dir, "checklist.json");
      if (existsSync(chkPath)) {
        const checklist = JSON.parse(readFileSync(chkPath, "utf8"));
        const [itemId, partId] = payload.slotId.split(":");
        for (const b of checklist.blocks ?? []) {
          for (const s of b.segments ?? []) {
            for (const i of s.items ?? []) {
              if (i.id === itemId) {
                const p = (i.parts ?? []).find((x: any) => x.id === partId);
                if (p) {
                  const partName = p.label?.value ?? p.label ?? p.title ?? p.text ?? p.id;
                  slotName = `${i.title}: ${partName}`;
                } else if (i.title) {
                  slotName = i.title;
                }
              }
            }
          }
        }
      }
    } catch (e) {}

    const html = htmlPage("Upload Photo", `<h1>Upload missing photo</h1><p class="muted">Please upload the missing photo for <strong>${safeHtml(slotName)}</strong>.</p>
<form class="panel" method="post" enctype="multipart/form-data">
<div style="margin-bottom:1rem;"><input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/heic" required></div>
<button class="primary" type="submit">Upload photo</button>
</form>`);
    ctx.send(ctx.res, 200, html);
    return true;
  }
  
  if (ctx.method === "POST") {
    let bodyBuffer: Buffer;
    try {
      bodyBuffer = await ctx.readBody(ctx.req);
    } catch (e) {
      ctx.send(ctx.res, 413, htmlPage("File too large", "<h1>File too large</h1><p>That file is larger than 10 MB. Nothing was saved.</p>"));
      return true;
    }
    
    if (bodyBuffer.length > 10 * 1024 * 1024) {
      ctx.send(ctx.res, 413, htmlPage("File too large", "<h1>File too large</h1><p>That file is larger than 10 MB. Nothing was saved.</p>"));
      return true;
    }

    const contentType = ctx.req.headers["content-type"] || "";
    const match = contentType.match(/boundary=([^;]+)/);
    if (!match) {
      ctx.send(ctx.res, 400, htmlPage("Bad Request", "<h1>Bad Request</h1><p>Invalid form data.</p>"));
      return true;
    }
    
    const { filename, content } = parseMultipartFormData(bodyBuffer, match[1]);
    if (!filename || !content) {
      ctx.send(ctx.res, 400, htmlPage("Bad Request", "<h1>Bad Request</h1><p>No photo found in upload.</p>"));
      return true;
    }
    
    const safeName = basename(filename).replace(/[^A-Za-z0-9._-]/g, "_");
    if (!checkMagicBytes(content, safeName)) {
      ctx.send(ctx.res, 400, htmlPage("Invalid file", "<h1>Invalid file</h1><p>The uploaded file is not a valid image or its format doesn't match its extension.</p>"));
      return true;
    }

    if (isBrowserState()) {
      ctx.send(ctx.res, 403, htmlPage("Read-only preview", "<h1>Read-only preview</h1><p>File uploads require a writable workspace disk (enabled on the Beam deployment).</p>"));
      return true;
    }
    
    const dir = findVisitDir(payload.visitId, ctx.root, ctx.visitsDir) ?? join(ctx.visitsDir, payload.visitId);
    const photosDir = join(dir, "photos");
    mkdirSync(photosDir, { recursive: true });
    const existing = readdirSync(photosDir).filter((f) => /\.(jpe?g|png|webp|heic)$/i.test(f));
    if (!existing.includes(safeName) && existing.length >= 15) {
      ctx.send(ctx.res, 400, htmlPage("Photo limit reached", "<h1>Photo limit reached</h1><p>A visit can hold at most 15 photos. Nothing was saved.</p>"));
      return true;
    }
    const dest = join(photosDir, safeName);
    writeFileSync(dest, content);
    
    consumeNonce(ctx.dataDir, payload.nonce);
    
    try {
      const fPath = join(dir, "filled.json");
      if (existsSync(fPath)) {
        const previous = JSON.parse(readFileSync(fPath, "utf8"));
        const slotOverrides = { ...(previous.slotOverrides || {}), [safeName]: payload.slotId };
        previous.slotOverrides = slotOverrides;
        
        let updated = previous;
        if (!ctx.isOffline) {
          await perceive(dir, safeName);
          
          const visit = loadVisit(dir);
          const { mapping, rules } = loadConfig();
          const template = readTemplateMapping(dir);
          const { items, order, facts } = reconcile(visit, mapping, previous.overrides || {}, template, slotOverrides);
          
          const verifiedPath = join(dir, "verified.json");
          if (existsSync(verifiedPath)) {
            try {
              const saved = JSON.parse(readFileSync(verifiedPath, "utf8"));
              applyVerifyChecks(items, saved.checks ?? []);
            } catch {}
          }

          const affectedItems: Record<string, FilledItem> = {};
          for (const [itemId, item] of Object.entries(items)) {
            if (item.slots && Object.values(item.slots).some((arr: any) => arr.includes(safeName))) {
              affectedItems[itemId] = item as FilledItem;
            }
          }
          if (Object.keys(affectedItems).length > 0) {
            await verify(dir, affectedItems, { saveVerified: false });
          }
          
          const flags = flag(rules, { facts, photos: visit.photos, items: items as any });
          updated = { ...previous, items, order, flags, slotOverrides };
        } else {
          const visit = loadVisit(dir);
          const { mapping, rules } = loadConfig();
          const template = readTemplateMapping(dir);
          const { items, order, facts } = reconcile(visit, mapping, previous.overrides || {}, template, slotOverrides);
          
          const verifiedPath = join(dir, "verified.json");
          if (existsSync(verifiedPath)) {
            try {
              const saved = JSON.parse(readFileSync(verifiedPath, "utf8"));
              applyVerifyChecks(items, saved.checks ?? []);
            } catch {}
          }

          const flags = flag(rules, { facts, photos: visit.photos, items: items as any });
          updated = { ...previous, items, order, flags, slotOverrides };
        }
        
        updated.date = updated.date ?? new Date().toISOString().slice(0, 10);
        writeFileSync(fPath, JSON.stringify(updated, null, 2));

        if (clickhouseStatus().ok && !ctx.isOffline && !ctx.isDemo && !(process.env.NODE_TEST_CONTEXT && !/(127\.0\.0\.1|localhost)/.test(process.env.CLICKHOUSE_URL || ""))) {
          try {
            await saveVisitToClickHouse(payload.visitId, updated.date, updated);
          } catch (e) {
            console.error("Failed to sync to ClickHouse", e);
          }
        }
      }
    } catch (e) {
      console.error("Targeted perceive+verify failed", e);
    }
    
    ctx.send(ctx.res, 200, htmlPage("Upload successful", drawnState("nothing-open", "Thank you. Your photo was added to the visit. You can close this page.", "")));
    return true;
  }
  
  return false;
});

WORKSPACE_ROUTES.push(async (ctx) => {
  if (ctx.method === "POST" && ctx.path[0] === "visits" && ctx.path[2] === "slots" && ctx.path[4] === "link") {
    if (ctx.isDemo && !ctx.isHostedDemo) {
      ctx.send(ctx.res, 403, "This workspace is in read-only demo mode. Changes are disabled.", "text/plain");
      return true;
    }
    const visitId = ctx.path[1];
    const slotId = ctx.path[3];
    const payload: UploadTokenPayload = {
      visitId,
      slotId,
      nonce: randomBytes(16).toString("hex"),
      exp: Date.now() + 24 * 60 * 60 * 1000
    };
    const token = isBrowserState()
      ? signSession(payload, getSessionSecret())
      : createShortUploadToken(ctx.dataDir, payload);
    const relLink = `/u/${token}`;
    ctx.redirect(ctx.res, `/visits/${encodeURIComponent(visitId)}?tab=open&upload_slot=${encodeURIComponent(slotId)}&upload_link=${encodeURIComponent(relLink)}`);
    return true;
  }
  if (ctx.method === "POST" && ctx.path[0] === "visits" && ctx.path[2] === "slots" && ctx.path[4] === "sms") {
    if (process.env.JAGRO_ENABLE_HOMEOWNER_SMS !== "1" || !vonageSmsStatus({ demo: ctx.isDemo, offline: ctx.isOffline }).enabled) {
      ctx.send(ctx.res, 403, "SMS sending is disabled.", "text/plain");
      return true;
    }
    const visitId = ctx.path[1];
    const slotId = ctx.path[3]; // format itemId:partId
    
    let phone = "";
    try {
      const body = await ctx.readBody(ctx.req);
      phone = new URLSearchParams(body.toString("utf8")).get("phone") || "";
    } catch (e) {}
    
    if (!phone) {
      ctx.redirect(ctx.res, `/visits/${encodeURIComponent(visitId)}?tab=open&upload_slot=${encodeURIComponent(slotId)}&notice=Provide a phone number`);
      return true;
    }
    
    const payload: UploadTokenPayload = {
      visitId,
      slotId,
      nonce: randomBytes(16).toString("hex"),
      exp: Date.now() + 24 * 60 * 60 * 1000 // 24h
    };
    const token = signSession(payload, getSessionSecret());
    const link = `${externalOrigin(ctx)}/u/${token}`;
    
    try {
      await sendSms(phone, `Jagro: Please upload the missing photo for ${slotId}. Click here: ${link}`);
      ctx.redirect(ctx.res, `/visits/${encodeURIComponent(visitId)}?tab=open&upload_slot=${encodeURIComponent(slotId)}&notice=SMS sent successfully`);
    } catch (e) {
      ctx.redirect(ctx.res, `/visits/${encodeURIComponent(visitId)}?tab=open&upload_slot=${encodeURIComponent(slotId)}&notice=${encodeURIComponent(`Failed to send SMS: ${(e as Error).message}`)}`);
    }
    return true;
  }
  return false;
});
