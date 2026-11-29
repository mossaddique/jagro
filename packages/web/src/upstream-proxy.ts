import { type IncomingMessage, type ServerResponse } from "node:http";

export const DEFAULT_UPSTREAM_URL = "https://70b6f30a-8b30-44c9-8eae-2f9fd750d04d-4173.app.beam.cloud";

const HEALTH_TTL_MS = 5_000;
let cachedHealth: { url: string; ok: boolean; expiresAt: number } | null = null;

/** Clears cached upstream health checks (used in unit tests). */
export function resetUpstreamHealthCache(): void {
  cachedHealth = null;
}

/** Returns the configured Beam upstream URL when running as Vercel front proxy, else empty string. */
export function getUpstreamUrl(): string {
  const raw = process.env.JAGRO_UPSTREAM_URL ?? (process.env.VERCEL === "1" ? DEFAULT_UPSTREAM_URL : "");
  return raw.trim().replace(/\/+$/, "");
}

/** Probes upstream `/healthz` with a short timeout and brief positive memoization. */
export async function checkUpstreamHealth(upstreamUrl: string): Promise<boolean> {
  const now = Date.now();
  if (cachedHealth && cachedHealth.url === upstreamUrl && cachedHealth.expiresAt > now && cachedHealth.ok) {
    return true;
  }
  try {
    const res = await fetch(`${upstreamUrl}/healthz`, {
      method: "GET",
      signal: AbortSignal.timeout(3_000),
    });
    const ok = res.ok;
    cachedHealth = { url: upstreamUrl, ok, expiresAt: now + (ok ? HEALTH_TTL_MS : 0) };
    return ok;
  } catch {
    cachedHealth = null;
    return false;
  }
}

/**
 * Forwards requests from jagro.vercel.app to the durable Beam workspace when healthy.
 * Returns false on upstream failure so the caller falls back cleanly to saved results.
 */
export async function tryProxyToUpstream(
  req: IncomingMessage,
  res: ServerResponse,
  upstreamUrl: string,
  readBody: (req: IncomingMessage) => Promise<Buffer>,
): Promise<boolean> {
  if (!(await checkUpstreamHealth(upstreamUrl))) {
    return false;
  }

  const method = (req.method ?? "GET").toUpperCase();
  let body: Buffer | undefined;
  if (method !== "GET" && method !== "HEAD") {
    try {
      body = await readBody(req);
    } catch (err) {
      res.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ error: (err as Error).message }));
      return true;
    }
  }

  const target = `${upstreamUrl}${req.url ?? "/"}`;
  const headers: Record<string, string> = {};
  const forwardHeaders = ["content-type", "accept", "cookie"] as const;
  for (const name of forwardHeaders) {
    const val = req.headers[name];
    if (typeof val === "string" && val) headers[name] = val;
  }
  if (typeof req.headers.host === "string" && req.headers.host) {
    headers["x-forwarded-host"] = req.headers.host;
  }
  headers["x-forwarded-proto"] = "https";
  if (typeof req.headers.origin === "string" && req.headers.origin) {
    try {
      const parsedOrigin = new URL(req.headers.origin);
      if (parsedOrigin.host === req.headers.host) {
        headers.origin = new URL(upstreamUrl).origin;
      } else {
        headers.origin = req.headers.origin;
      }
    } catch {}
  }

  const timeoutMs = method === "GET" || method === "HEAD" ? 12_000 : 240_000;
  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(target, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    cachedHealth = null;
    return false;
  }

  if ((method === "GET" || method === "HEAD") && upstreamRes.status >= 502) {
    cachedHealth = null;
    return false;
  }

  const outHeaders: Record<string, string | string[]> = {};
  const copySingle = (name: string) => {
    const v = upstreamRes.headers.get(name);
    if (v) outHeaders[name] = v;
  };
  copySingle("content-type");
  copySingle("x-jagro-cache");
  copySingle("x-content-type-options");
  copySingle("content-security-policy");

  const loc = upstreamRes.headers.get("location");
  if (loc) {
    outHeaders.location = loc.startsWith(upstreamUrl) ? loc.slice(upstreamUrl.length) || "/" : loc;
  }

  const setCookies = typeof upstreamRes.headers.getSetCookie === "function" ? upstreamRes.headers.getSetCookie() : [];
  if (setCookies.length > 0) {
    outHeaders["set-cookie"] = setCookies.map((c) => c.replace(/;\s*Domain=[^;]+/gi, ""));
  }

  const ct = upstreamRes.headers.get("content-type") ?? "";
  if (ct.includes("text/html") || ct.includes("application/json")) {
    outHeaders["cache-control"] = "no-store";
  }

  const payload = Buffer.from(await upstreamRes.arrayBuffer());
  res.writeHead(upstreamRes.status, outHeaders).end(payload);
  return true;
}
