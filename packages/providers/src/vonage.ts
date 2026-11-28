import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type VonageStatus = {
  enabled: boolean;
  reason: string;
};

/** Reads KEY=value lines from .env into process.env without overriding existing keys. */
export function loadEnv(): void {
  const file = join(ROOT, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[2] && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/**
 * Returns whether Vonage 2FA is active.
 * Off for local make serve (!opts.hosted and JAGRO_HOSTED!=1), off in --demo mode.
 * Enabled only when hosted and both VONAGE_API_KEY and VONAGE_API_SECRET are set.
 */
export function vonageStatus(opts: { hosted?: boolean; demo?: boolean } = {}): VonageStatus {
  loadEnv();
  if (opts.demo) {
    return { enabled: false, reason: "Demo mode is active (read-only)." };
  }
  const hosted = opts.hosted !== undefined ? opts.hosted : (process.env.JAGRO_HOSTED === "1" || process.env.JAGRO_HOSTED === "true");
  if (!hosted) {
    return { enabled: false, reason: "Local mode (not hosted)." };
  }
  const key = process.env.VONAGE_API_KEY;
  const secret = process.env.VONAGE_API_SECRET;
  if (!key || !secret) {
    return { enabled: false, reason: "VONAGE_API_KEY or VONAGE_API_SECRET is missing." };
  }
  return { enabled: true, reason: "Vonage 2FA is enabled." };
}

export function isVonageEnabled(opts: { hosted?: boolean; demo?: boolean } = {}): boolean {
  return vonageStatus(opts).enabled;
}

/**
 * Constructs Authorization header.
 * Defaults to Basic base64(key:secret).
 * Uses Bearer if VONAGE_AUTH_MODE === "bearer" or key starts with "eyJ".
 */
export function getVonageAuthHeader(apiKey?: string, apiSecret?: string): string {
  loadEnv();
  const key = apiKey ?? process.env.VONAGE_API_KEY ?? "";
  const secret = apiSecret ?? process.env.VONAGE_API_SECRET ?? "";
  const authMode = process.env.VONAGE_AUTH_MODE;

  if (authMode === "bearer" || key.startsWith("eyJ")) {
    return `Bearer ${key}`;
  }
  const credentials = Buffer.from(`${key}:${secret}`).toString("base64");
  return `Basic ${credentials}`;
}

/**
 * Starts a Vonage Verify v2 request via SMS.
 * Calls POST /v2/verify with brand "Jagro".
 */
export async function startVerify(phone: string): Promise<{ requestId: string }> {
  loadEnv();
  const key = process.env.VONAGE_API_KEY;
  if (!key) {
    throw new Error("Vonage is offline: VONAGE_API_KEY is not set.");
  }
  const baseUrl = (process.env.VONAGE_BASE_URL || "https://api.nexmo.com").replace(/\/+$/, "");
  const url = `${baseUrl}/v2/verify`;
  const authHeader = getVonageAuthHeader();

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify({
        brand: "Jagro",
        workflow: [{ channel: "sms", to: phone }],
      }),
    });
  } catch (err) {
    throw new Error(`Vonage Verify request failed to connect: ${(err as Error).message}`);
  }

  if (res.status === 401) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Vonage authentication failed (401 Unauthorized): ${text || "Check VONAGE_API_KEY and VONAGE_API_SECRET, or use VONAGE_AUTH_MODE=bearer if using a Bearer token."}`
    );
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Vonage startVerify failed with status ${res.status}: ${text}`);
  }

  const data = (await res.json()) as { request_id?: string; requestId?: string };
  const requestId = data.requestId || data.request_id;
  if (!requestId) {
    throw new Error("Vonage startVerify succeeded but returned no requestId");
  }

  return { requestId };
}

/**
 * Checks a verification code against Vonage Verify v2.
 * Calls POST /v2/verify/:requestId with { code }.
 */
export async function checkVerify(
  requestId: string,
  code: string
): Promise<{ verified: boolean; status: string }> {
  loadEnv();
  const key = process.env.VONAGE_API_KEY;
  if (!key) {
    throw new Error("Vonage is offline: VONAGE_API_KEY is not set.");
  }
  const baseUrl = (process.env.VONAGE_BASE_URL || "https://api.nexmo.com").replace(/\/+$/, "");
  const url = `${baseUrl}/v2/verify/${encodeURIComponent(requestId)}`;
  const authHeader = getVonageAuthHeader();

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body: JSON.stringify({ code }),
    });
  } catch (err) {
    throw new Error(`Vonage checkVerify failed to connect: ${(err as Error).message}`);
  }

  if (res.status === 401) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Vonage authentication failed (401 Unauthorized): ${text || "Check VONAGE_API_KEY and VONAGE_API_SECRET, or use VONAGE_AUTH_MODE=bearer if using a Bearer token."}`
    );
  }

  if (res.ok) {
    const data = (await res.json().catch(() => ({}))) as { status?: string };
    const status = data.status || "completed";
    return {
      verified: status.toLowerCase() === "completed",
      status,
    };
  }

  if (res.status === 400 || res.status === 404 || res.status === 409 || res.status === 422) {
    let status = "invalid_code";
    try {
      const data = (await res.json()) as { status?: string; detail?: string; title?: string };
      status = data.status || data.detail || data.title || "invalid_code";
    } catch {
      status = "invalid_code";
    }
    return { verified: false, status };
  }

  const text = await res.text().catch(() => "");
  throw new Error(`Vonage checkVerify failed with status ${res.status}: ${text}`);
}

/**
 * Resolves session secret from environment.
 */
export function getSessionSecret(): string {
  loadEnv();
  return process.env.SESSION_SECRET || process.env.VONAGE_API_SECRET || "jagro-session-secret-fallback";
}

/**
 * Signs a session payload using HMAC-SHA256.
 * Output format: <encodedPayload>.<signature>
 */
export function signSession(
  payload: Record<string, unknown> | string,
  secret: string = getSessionSecret()
): string {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload);
  const encoded = Buffer.from(data, "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

/**
 * Verifies a signed session token or cookie string.
 * Returns decoded payload on success or null if tampered, expired, or invalid.
 */
export function verifySession<T = Record<string, unknown>>(
  tokenOrCookie: string,
  secret: string = getSessionSecret()
): T | null {
  if (!tokenOrCookie || typeof tokenOrCookie !== "string") return null;

  let token = tokenOrCookie.trim();
  if (token.includes(";")) {
    const match = token.match(/(?:^|;\s*)(?:jagro_session|session)=([^;]+)/);
    if (match && match[1]) token = match[1].trim();
  } else if (token.startsWith("jagro_session=") || token.startsWith("session=")) {
    token = token.split("=")[1].trim();
  }

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;

  const expectedSig = createHmac("sha256", secret).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(signature, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const raw = Buffer.from(encoded, "base64url").toString("utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
    if (parsed && typeof parsed === "object" && parsed !== null && "exp" in parsed) {
      const exp = (parsed as { exp: unknown }).exp;
      if (typeof exp === "number" && Date.now() > exp) {
        return null;
      }
    }
    return parsed as T;
  } catch {
    return null;
  }
}
