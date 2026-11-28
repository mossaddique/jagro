/** Unit tests for Vonage Verify v2 provider and session helpers. */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import {
  checkVerify,
  getSessionSecret,
  getVonageAuthHeader,
  signSession,
  startVerify,
  verifySession,
  vonageStatus,
} from "../packages/providers/src/vonage.ts";

let server: Server;
let serverUrl = "";
const requests: { method?: string; url?: string; headers: Record<string, string | string[] | undefined>; body: string }[] = [];

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });

      const auth = req.headers.authorization || "";
      const isBadAuth = auth.includes("bad-credentials") ||
        (auth.startsWith("Basic ") && Buffer.from(auth.slice(6), "base64").toString().includes("bad-credentials"));
      if (isBadAuth) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }

      if (req.method === "POST" && req.url === "/v2/verify") {
        const payload = JSON.parse(body);
        if (payload.brand === "Jagro" && payload.workflow?.[0]?.to) {
          res.writeHead(202, { "content-type": "application/json" });
          res.end(JSON.stringify({ request_id: "req-xyz-98765" }));
          return;
        }
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ detail: "Missing required fields" }));
        return;
      }

      if (req.method === "POST" && req.url?.startsWith("/v2/verify/")) {
        const payload = JSON.parse(body);
        if (payload.code === "123456") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "completed" }));
          return;
        }
        if (payload.code === "222222") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "failed" }));
          return;
        }
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "invalid_code", detail: "The code is incorrect" }));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "Not found" }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  serverUrl = `http://127.0.0.1:${port}`;
});

after(() => {
  server?.close();
});

beforeEach(() => {
  requests.length = 0;
  delete process.env.VONAGE_API_KEY;
  delete process.env.VONAGE_API_SECRET;
  delete process.env.VONAGE_BASE_URL;
  delete process.env.VONAGE_AUTH_MODE;
  delete process.env.JAGRO_HOSTED;
});

test("vonageStatus is off when !hosted", () => {
  process.env.VONAGE_API_KEY = "test-key";
  process.env.VONAGE_API_SECRET = "test-secret";

  assert.equal(vonageStatus({ hosted: false }).enabled, false);
  assert.equal(vonageStatus().enabled, false);

  process.env.JAGRO_HOSTED = "0";
  assert.equal(vonageStatus().enabled, false);
});

test("vonageStatus is off in demo mode", () => {
  process.env.VONAGE_API_KEY = "test-key";
  process.env.VONAGE_API_SECRET = "test-secret";
  process.env.JAGRO_HOSTED = "1";

  assert.equal(vonageStatus({ hosted: true, demo: true }).enabled, false);
});

test("vonageStatus is off when key/secret missing", () => {
  assert.equal(vonageStatus({ hosted: true }).enabled, false);

  process.env.VONAGE_API_KEY = "test-key";
  assert.equal(vonageStatus({ hosted: true }).enabled, false);

  delete process.env.VONAGE_API_KEY;
  process.env.VONAGE_API_SECRET = "test-secret";
  assert.equal(vonageStatus({ hosted: true }).enabled, false);
});

test("vonageStatus is enabled only when hosted and credentials set", () => {
  process.env.VONAGE_API_KEY = "test-key";
  process.env.VONAGE_API_SECRET = "test-secret";

  assert.equal(vonageStatus({ hosted: true }).enabled, true);

  process.env.JAGRO_HOSTED = "1";
  assert.equal(vonageStatus().enabled, true);
});

test("startVerify 202 returning requestId", async () => {
  process.env.VONAGE_BASE_URL = serverUrl;
  process.env.VONAGE_API_KEY = "mykey";
  process.env.VONAGE_API_SECRET = "mysecret";

  const res = await startVerify("+491701234567");
  assert.equal(res.requestId, "req-xyz-98765");

  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/v2/verify");
  assert.equal(req.headers["authorization"], `Basic ${Buffer.from("mykey:mysecret").toString("base64")}`);

  const parsedBody = JSON.parse(req.body);
  assert.equal(parsedBody.brand, "Jagro");
  assert.deepEqual(parsedBody.workflow, [{ channel: "sms", to: "+491701234567" }]);
});

test("startVerify supports Bearer auth mode and JWT keys", async () => {
  process.env.VONAGE_BASE_URL = serverUrl;
  process.env.VONAGE_API_SECRET = "mysecret";

  // Bearer auth mode via env
  process.env.VONAGE_API_KEY = "bearer-token-123";
  process.env.VONAGE_AUTH_MODE = "bearer";
  await startVerify("+491701111111");
  assert.equal(requests[0].headers["authorization"], "Bearer bearer-token-123");

  // Bearer auth mode via eyJ prefix
  delete process.env.VONAGE_AUTH_MODE;
  process.env.VONAGE_API_KEY = "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.payload";
  await startVerify("+491702222222");
  assert.equal(requests[1].headers["authorization"], "Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.payload");
});

test("checkVerify 200 completed returning verified: true", async () => {
  process.env.VONAGE_BASE_URL = serverUrl;
  process.env.VONAGE_API_KEY = "mykey";
  process.env.VONAGE_API_SECRET = "mysecret";

  const res = await checkVerify("req-xyz-98765", "123456");
  assert.equal(res.verified, true);
  assert.equal(res.status, "completed");

  const req = requests[0];
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/v2/verify/req-xyz-98765");
  const parsedBody = JSON.parse(req.body);
  assert.equal(parsedBody.code, "123456");
});

test("invalid code returning verified: false", async () => {
  process.env.VONAGE_BASE_URL = serverUrl;
  process.env.VONAGE_API_KEY = "mykey";
  process.env.VONAGE_API_SECRET = "mysecret";

  // 400 with invalid code
  const resBadCode = await checkVerify("req-xyz-98765", "000000");
  assert.equal(resBadCode.verified, false);
  assert.equal(resBadCode.status, "invalid_code");

  // 200 with failed status
  const resFailed = await checkVerify("req-xyz-98765", "222222");
  assert.equal(resFailed.verified, false);
  assert.equal(resFailed.status, "failed");
});

test("auth failure on 401 throws a descriptive error", async () => {
  process.env.VONAGE_BASE_URL = serverUrl;
  process.env.VONAGE_API_KEY = "bad-credentials";
  process.env.VONAGE_API_SECRET = "wrong";

  await assert.rejects(
    () => startVerify("+491700000000"),
    /401 Unauthorized/
  );
  await assert.rejects(
    () => checkVerify("req-xyz", "123456"),
    /401 Unauthorized/
  );
});

test("HMAC session cookie signing, verification, and tamper rejection", () => {
  const secret = "test-session-secret-key-12345";
  const payload = { phone: "+491701234567", role: "installer", verified: true };

  const token = signSession(payload, secret);
  assert.ok(token);
  assert.equal(token.split(".").length, 2);

  // Successful verification
  const verified = verifySession<typeof payload>(token, secret);
  assert.deepEqual(verified, payload);

  // Cookie string with prefix and whitespace
  const cookieHeader = `other_cookie=abc; jagro_session=${token}; visited=1`;
  const fromCookie = verifySession<typeof payload>(cookieHeader, secret);
  assert.deepEqual(fromCookie, payload);

  // Tamper payload
  const [enc, sig] = token.split(".");
  const tamperedPayload = Buffer.from(JSON.stringify({ phone: "+491709999999" })).toString("base64url") + "." + sig;
  assert.equal(verifySession(tamperedPayload, secret), null);

  // Tamper signature
  const tamperedSig = enc + "." + "A".repeat(sig.length);
  assert.equal(verifySession(tamperedSig, secret), null);

  // Wrong secret
  assert.equal(verifySession(token, "different-secret-key"), null);

  // Malformed tokens
  assert.equal(verifySession("", secret), null);
  assert.equal(verifySession("invalid-token-no-dot", secret), null);
  assert.equal(verifySession("a.b.c", secret), null);

  // Expired session
  const expiredPayload = { phone: "+491701234567", exp: Date.now() - 10000 };
  const expiredToken = signSession(expiredPayload, secret);
  assert.equal(verifySession(expiredToken, secret), null);

  // Future valid session
  const validExpPayload = { phone: "+491701234567", exp: Date.now() + 60000 };
  const validExpToken = signSession(validExpPayload, secret);
  assert.deepEqual(verifySession(validExpToken, secret), validExpPayload);
});
