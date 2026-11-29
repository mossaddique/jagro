import assert from "node:assert/strict";
import { join } from "node:path";
process.env.JAGRO_DATA_DIR = join(process.cwd(), "data-test");

import { createServer, type Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { randomBytes } from "node:crypto";
import { writeFileSync, mkdirSync, existsSync, rmSync, readFileSync } from "node:fs";

import {
  vonageSmsStatus,
  sendSms,
  signSession,
  getSessionSecret,
  resetUsage,
  getUsage
} from "../packages/providers/src/index.ts";
import { handle } from "../packages/web/src/server.ts";

let vonageServer: Server;
let vonageUrl = "";
let geminiServer: Server;
let geminiUrl = "";
let webServer: Server;
let webUrl = "";

const reqs: any[] = [];
const geminiReqs: any[] = [];

before(async () => {
  vonageServer = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => body += chunk);
    req.on("end", () => {
      reqs.push({ url: req.url, method: req.method, headers: req.headers, body });
      const auth = req.headers.authorization || "";
      if (auth.includes(Buffer.from("bad:s").toString("base64"))) {
        res.writeHead(401);
        res.end("Unauthorized");
        return;
      }
      res.writeHead(202);
      res.end(JSON.stringify({ "message-count": "1", messages: [{ "message-id": "123", status: "0" }] }));
    });
  });
  await new Promise<void>((r) => vonageServer.listen(0, "127.0.0.1", r));
  vonageUrl = `http://127.0.0.1:${(vonageServer.address() as any).port}`;

  geminiServer = createServer((req, res) => {
    geminiReqs.push({ url: req.url, method: req.method });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ ok: true }) } }]
    }));
  });
  await new Promise<void>((r) => geminiServer.listen(0, "127.0.0.1", r));
  geminiUrl = `http://127.0.0.1:${(geminiServer.address() as any).port}`;

  webServer = createServer(handle);
  await new Promise<void>((r) => webServer.listen(0, "127.0.0.1", r));
  webUrl = `http://127.0.0.1:${(webServer.address() as any).port}`;
});

after(async () => {
  vonageServer?.close();
  geminiServer?.close();
  webServer?.close();
  try {
    const rootDataDir = join(process.cwd(), "data");
    const v1Dir = join(rootDataDir, "visits", "v1");
    if ((await import("node:fs")).existsSync(v1Dir)) {
      (await import("node:fs")).rmSync(v1Dir, { recursive: true, force: true });
    }
    const dataTestDir = join(process.cwd(), "data-test");
    if ((await import("node:fs")).existsSync(dataTestDir)) {
      (await import("node:fs")).rmSync(dataTestDir, { recursive: true, force: true });
    }
  } catch(e) {}
});

beforeEach(() => {
  reqs.length = 0;
  geminiReqs.length = 0;
  process.env.VONAGE_API_KEY = "";
  process.env.VONAGE_API_SECRET = "";
  process.env.VONAGE_SMS_FROM = "";
  process.env.VONAGE_MESSAGES_URL = vonageUrl;
  process.env.JAGRO_OFFLINE = "0";
  process.env.JAGRO_DEMO = "0";
  delete process.env.JAGRO_ENABLE_HOMEOWNER_SMS;
  process.env.JAGRO_BASE_URL = geminiUrl;
  process.env.JAGRO_MODE = "cloud";
  process.env.GEMINI_API_KEY = "dummy";
  resetUsage();
});

test("vonageSmsStatus off when empty", () => {
  assert.equal(vonageSmsStatus().enabled, false);
});

test("vonageSmsStatus enabled when key and secret set", () => {
  process.env.VONAGE_API_KEY = "k";
  process.env.VONAGE_API_SECRET = "s";
  assert.equal(vonageSmsStatus().enabled, true);
});

test("sendSms 202 success (defaults sender to Vonage APIs)", async () => {
  process.env.VONAGE_API_KEY = "k";
  process.env.VONAGE_API_SECRET = "s";
  await sendSms("+123", "Hello");
  assert.equal(reqs.length, 1);
  assert.match(reqs[0].body, /Hello/);
  assert.match(reqs[0].body, /"from":"Vonage APIs"/);
});

test("POST /visits/:id/slots/:slotId/sms stays gated off by default and sends when JAGRO_ENABLE_HOMEOWNER_SMS=1", async () => {
  process.env.VONAGE_API_KEY = "k";
  process.env.VONAGE_API_SECRET = "s";
  const rootDataDir = join(process.cwd(), "data");
  const vDir = join(rootDataDir, "visits", "v1");
  mkdirSync(vDir, { recursive: true });
  writeFileSync(join(vDir, "checklist.json"), JSON.stringify({
    name: "V1", blocks: [{ segments: [{ items: [{ id: "i1", title: "Roof photo", type: "Image", parts: [{ id: "p1", label: "Roof" }] }] }] }]
  }));

  // Off by default -> 403
  const blockedRes = await fetch(`${webUrl}/visits/v1/slots/i1:p1/sms`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "phone=%2B491510000001",
    redirect: "manual",
  });
  assert.equal(blockedRes.status, 403);
  assert.equal(reqs.length, 0);

  // Flag enabled -> 303 + Vonage APIs sender
  process.env.JAGRO_ENABLE_HOMEOWNER_SMS = "1";
  const smsRes = await fetch(`${webUrl}/visits/v1/slots/i1:p1/sms`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "phone=%2B491510000001",
    redirect: "manual",
  });
  assert.equal(smsRes.status, 303);
  assert.equal(reqs.length, 1);
  assert.match(reqs[0].body, /\/u\//);

  // One-time link + QR code panel works without SMS flag
  delete process.env.JAGRO_ENABLE_HOMEOWNER_SMS;
  const linkRes = await fetch(`${webUrl}/visits/v1/slots/i1:p1/link`, { method: "POST", redirect: "manual" });
  assert.equal(linkRes.status, 303);
  const loc = linkRes.headers.get("location") ?? "";
  assert.match(loc, /upload_link=%2Fu%2F/);

  const slotsHtml = await (await fetch(`${webUrl}${loc}`)).text();
  assert.match(slotsHtml, /id="upload-link-url"/);
  assert.match(slotsHtml, /id="copy-upload-link"/);
  assert.match(slotsHtml, /<svg[^>]+role="img"[^>]+QR code for one-time upload link/);

  const matchUrl = slotsHtml.match(/value="(https?:\/\/[^"]+\/u\/[^"]+)"/);
  assert.ok(matchUrl, "Expected full copyable /u/:token URL");
  const shortUrl = matchUrl[1];
  assert.equal((await fetch(shortUrl)).status, 200);

  const formBoundary = "----JagroShortTokenBoundary";
  const pngBody = Buffer.concat([
    Buffer.from(`--${formBoundary}\r\nContent-Disposition: form-data; name="photo"; filename="qr-slot.png"\r\nContent-Type: image/png\r\n\r\n`),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from(`\r\n--${formBoundary}--`),
  ]);
  const uploadRes = await fetch(shortUrl, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${formBoundary}` },
    body: pngBody,
  });
  assert.equal(uploadRes.status, 200);
  assert.equal((await fetch(shortUrl)).status, 410);
});

test("sendSms 401 failure", async () => {
  process.env.VONAGE_API_KEY = "bad";
  process.env.VONAGE_API_SECRET = "s";
  process.env.VONAGE_SMS_FROM = "Jagro";
  await assert.rejects(() => sendSms("+123", "Hello"), /401/);
});

test("upload link endpoints", async () => {
  const dataDir = join(process.cwd(), "data-test-upload");
  process.env.JAGRO_DATA_DIR = dataDir; // Only affects runtime checks inside route handlers if any, but server.ts already evaluated!
  
  // The actual visitsDir used by server.ts is evaluated at load time.
  // Wait, I can just read ctx.visitsDir which is used by upload-links.ts!
  // In my test, I should write the setup data to where server.ts actually looks.
  const rootDataDir = join(process.cwd(), "data");
  const visitsDir = join(rootDataDir, "visits");
  mkdirSync(rootDataDir, { recursive: true });
  mkdirSync(visitsDir, { recursive: true });
  mkdirSync(join(visitsDir, "v1"), { recursive: true });
  mkdirSync(join(visitsDir, "v1"), { recursive: true });
  
  writeFileSync(join(visitsDir, "v1", "checklist.json"), JSON.stringify({
    name: "V1", blocks: [{ segments: [{ items: [{ id: "i1", type: "Image", parts: [{id: "p1"}] }] }] }]
  }));
  writeFileSync(join(visitsDir, "v1", "filled.json"), JSON.stringify({
    items: {}, order: [], flags: [], slotOverrides: {},
    usage: { model_calls: 0, search_calls: 0, cache_hits: 0 },
    stages: {}
  }));

  const payload = {
    visitId: "v1",
    slotId: "i1:p1",
    nonce: randomBytes(16).toString("hex"),
    exp: Date.now() + 60000
  };
  const token = signSession(payload, getSessionSecret());

  // GET valid
  const res1 = await fetch(`${webUrl}/u/${token}`);
  assert.equal(res1.status, 200);

  // POST expired
  const expToken = signSession({ ...payload, exp: Date.now() - 1000 }, getSessionSecret());
  const resExp = await fetch(`${webUrl}/u/${expToken}`);
  assert.equal(resExp.status, 410);

  // POST invalid signature
  const resSig = await fetch(`${webUrl}/u/${token}bad`);
  assert.equal(resSig.status, 403);

  // POST valid genuine JPEG
  const formBoundary = "----WebKitFormBoundary7MA4YWxkTrZu0gW";
  const jpegBody = Buffer.concat([
    Buffer.from(`--${formBoundary}\r\nContent-Disposition: form-data; name="photo"; filename="test.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from(`\r\n--${formBoundary}--`)
  ]);

  const resPost = await fetch(`${webUrl}/u/${token}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${formBoundary}` },
    body: jpegBody
  });
  assert.equal(resPost.status, 200);

  // Replay
  const resReplay = await fetch(`${webUrl}/u/${token}`);
  assert.equal(resReplay.status, 410);

  // Spoofed jpg (HTML payload)
  const spoofPayload = { ...payload, nonce: randomBytes(16).toString("hex") };
  const spoofToken = signSession(spoofPayload, getSessionSecret());
  const spoofBody = Buffer.concat([
    Buffer.from(`--${formBoundary}\r\nContent-Disposition: form-data; name="photo"; filename="spoof.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
    Buffer.from("<!DOCTYPE html><html></html>"),
    Buffer.from(`\r\n--${formBoundary}--`)
  ]);
  const resSpoof = await fetch(`${webUrl}/u/${spoofToken}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${formBoundary}` },
    body: spoofBody
  });
  assert.equal(resSpoof.status, 400);

  // 2-call perceive + verify check
  // getUsage().model_calls should be <= 2
  const usage = getUsage();
  assert.ok(usage.model_calls <= 2, `Expected at most 2 model calls, got ${usage.model_calls}`);
  assert.ok(existsSync(join(visitsDir, "v1", "photos", "test.jpg")), "Photo saved");
});

test(">10MB rejected", async () => {
  const token = signSession({ visitId: "v1", slotId: "i1:p1", nonce: "n2", exp: Date.now() + 60000 }, getSessionSecret());
  const bigBody = Buffer.alloc(11 * 1024 * 1024);
  const resBig = await fetch(`${webUrl}/u/${token}`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=b` },
    body: bigBody
  });
  assert.equal(resBig.status, 413);
});
