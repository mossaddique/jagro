import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { getSessionSecret, verifySession, signSession, vonageSmsStatus, sendSms } from "../../providers/src/index.ts";
import { PUBLIC_ROUTES, WORKSPACE_ROUTES, type RouteContext } from "./routes.ts";
import { randomBytes } from "node:crypto";
import { loadConfig } from "../../pipeline/src/fill.ts";
import { loadVisit } from "../../pipeline/src/visit.ts";
import { reconcile } from "../../pipeline/src/reconcile.ts";
import { flag } from "../../pipeline/src/flags.ts";
import { readTemplateMapping, perceive, verify } from "../../pipeline/src/stages.ts";
import type { FilledItem } from "../../pipeline/src/types.ts";

export type UploadTokenPayload = {
  visitId: string;
  slotId: string;
  nonce: string;
  exp: number;
};

function readUsedNonces(dataDir: string): string[] {
  const p = join(dataDir, "upload-tokens.json");
  if (!existsSync(p)) return [];
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return []; }
}

function consumeNonce(dataDir: string, nonce: string): void {
  const nonces = readUsedNonces(dataDir);
  nonces.push(nonce);
  writeFileSync(join(dataDir, "upload-tokens.json"), JSON.stringify(nonces, null, 2));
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

function pageUpload(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:1rem;color:#141414;background:#fff;}h1{font-size:1.5rem;margin-bottom:0.5rem;}p{margin-top:0;color:#555;}.panel{background:#f9f9f9;padding:1rem;border-radius:8px;margin-top:1rem;}.primary{background:#141414;color:#fff;border:none;padding:0.5rem 1rem;border-radius:4px;font-size:1rem;cursor:pointer;}.primary:hover{background:#333;}.notice{color:#d32f2f;background:#ffebee;padding:0.5rem;border-radius:4px;margin-bottom:1rem;}</style></head><body><main>${body}</main></body></html>`;
}

PUBLIC_ROUTES.push(async (ctx) => {
  if (ctx.path[0] !== "u" || !ctx.path[1]) return false;
  const token = ctx.path[1];
  
  let payload = verifySession<UploadTokenPayload>(token, getSessionSecret());
  if (!payload) {
    try {
      const parts = token.split(".");
      if (parts.length === 2) {
        const [encoded, signature] = parts;
        const expectedSig = (await import("node:crypto")).createHmac("sha256", getSessionSecret()).update(encoded).digest("base64url");
        const sigBuf = Buffer.from(signature, "utf8");
        const expBuf = Buffer.from(expectedSig, "utf8");
        if (sigBuf.length === expBuf.length && (await import("node:crypto")).timingSafeEqual(sigBuf, expBuf)) {
          const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
          if (parsed && typeof parsed === "object" && parsed.exp && Date.now() > parsed.exp) {
            ctx.send(ctx.res, 410, pageUpload("Link expired", "<h1>Link expired</h1><p>This upload link has expired.</p>"));
            return true;
          }
        }
      }
    } catch {}
    
    ctx.send(ctx.res, 403, pageUpload("Forbidden", "<h1>Forbidden</h1><p>Invalid or tampered upload link.</p>"));
    return true;
  }
  
  if (Date.now() > payload.exp) {
    ctx.send(ctx.res, 410, pageUpload("Link expired", "<h1>Link expired</h1><p>This upload link has expired.</p>"));
    return true;
  }
  
  const nonces = readUsedNonces(ctx.dataDir);
  if (nonces.includes(payload.nonce)) {
    ctx.send(ctx.res, 410, pageUpload("Already used", "<h1>Already used</h1><p>This upload link has already been used.</p>"));
    return true;
  }
  
  if (ctx.method === "GET") {
    const html = pageUpload("Upload Photo", `<h1>Upload missing photo</h1><p>Please upload the missing photo for: <strong>${payload.slotId}</strong>.</p>
<form class="panel" method="post" enctype="multipart/form-data">
<div style="margin-bottom:1rem;"><input type="file" name="photo" accept="image/jpeg,image/png,image/webp,image/heic" required></div>
<button type="submit" class="primary">Upload Photo</button>
</form>`);
    ctx.send(ctx.res, 200, html);
    return true;
  }
  
  if (ctx.method === "POST") {
    let bodyBuffer: Buffer;
    try {
      bodyBuffer = await ctx.readBody(ctx.req);
    } catch (e) {
      ctx.send(ctx.res, 413, pageUpload("File too large", "<h1>File too large</h1><p>That file is larger than 10 MB. Nothing was saved.</p>"));
      return true;
    }
    
    if (bodyBuffer.length > 10 * 1024 * 1024) {
      ctx.send(ctx.res, 413, pageUpload("File too large", "<h1>File too large</h1><p>That file is larger than 10 MB. Nothing was saved.</p>"));
      return true;
    }

    const contentType = ctx.req.headers["content-type"] || "";
    const match = contentType.match(/boundary=([^;]+)/);
    if (!match) {
      ctx.send(ctx.res, 400, pageUpload("Bad Request", "<h1>Bad Request</h1><p>Invalid form data.</p>"));
      return true;
    }
    
    const { filename, content } = parseMultipartFormData(bodyBuffer, match[1]);
    if (!filename || !content) {
      ctx.send(ctx.res, 400, pageUpload("Bad Request", "<h1>Bad Request</h1><p>No photo found in upload.</p>"));
      return true;
    }
    
    const safeName = basename(filename).replace(/[^A-Za-z0-9._-]/g, "_");
    if (!checkMagicBytes(content, safeName)) {
      ctx.send(ctx.res, 400, pageUpload("Invalid file", "<h1>Invalid file</h1><p>The uploaded file is not a valid image or its format doesn't match its extension.</p>"));
      return true;
    }
    
    const dir = join(ctx.visitsDir, payload.visitId);
    mkdirSync(join(dir, "photos"), { recursive: true });
    const dest = join(dir, "photos", safeName);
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
          const flags = flag(rules, { facts, photos: visit.photos, items: items as any });
          updated = { ...previous, items, order, flags, slotOverrides };
        }
        
        writeFileSync(fPath, JSON.stringify(updated, null, 2));
      }
    } catch (e) {
      console.error("Targeted perceive+verify failed", e);
    }
    
    ctx.send(ctx.res, 200, pageUpload("Upload successful", "<h1>Upload successful</h1><p>Thank you! Your photo has been securely uploaded and attached to the visit.</p>"));
    return true;
  }
  
  return false;
});

WORKSPACE_ROUTES.push(async (ctx) => {
  if (ctx.method === "POST" && ctx.path[0] === "visits" && ctx.path[2] === "slots" && ctx.path[4] === "sms") {
    if (process.env.JAGRO_ENABLE_HOMEOWNER_SMS !== "1" || !vonageSmsStatus().enabled) {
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
      ctx.redirect(ctx.res, `/visits/${visitId}/slots?notice=Provide a phone number`);
      return true;
    }
    
    const payload: UploadTokenPayload = {
      visitId,
      slotId,
      nonce: randomBytes(16).toString("hex"),
      exp: Date.now() + 24 * 60 * 60 * 1000 // 24h
    };
    const token = signSession(payload, getSessionSecret());
    const link = `${ctx.url.origin}/u/${token}`;
    
    try {
      await sendSms(phone, `Jagro: Please upload the missing photo for ${slotId}. Click here: ${link}`);
      ctx.redirect(ctx.res, `/visits/${visitId}/slots?notice=SMS sent successfully`);
    } catch (e) {
      ctx.redirect(ctx.res, `/visits/${visitId}/slots?notice=Failed to send SMS: ${(e as Error).message}`);
    }
    return true;
  }
  return false;
});
