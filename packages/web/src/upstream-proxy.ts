import { readFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function loadDefaultUpstreamUrl(): string {
  try {
    const parsed = JSON.parse(readFileSync(join(ROOT, "config", "upstream.json"), "utf8")) as { beam_upstream_url?: string };
    return (parsed.beam_upstream_url ?? "").trim().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export const DEFAULT_UPSTREAM_URL = loadDefaultUpstreamUrl();

export type UpstreamProbe = {
  ok: boolean;
  upstreamHost: string;
  daily_model_calls?: number;
  daily_model_cap?: number;
  quota_persisted?: boolean;
};

const HEALTH_TTL_MS = 5_000;
let cachedProbe: { url: string; probe: UpstreamProbe; expiresAt: number } | null = null;

/** Clears cached upstream health checks (used in unit tests). */
export function resetUpstreamHealthCache(): void {
  cachedProbe = null;
}

/** Returns the configured Beam upstream URL when running as Vercel front proxy, else empty string. */
export function getUpstreamUrl(): string {
  const raw = process.env.JAGRO_UPSTREAM_URL ?? (process.env.VERCEL === "1" ? DEFAULT_UPSTREAM_URL : "");
  return raw.trim().replace(/\/+$/, "");
}

/** Probes upstream `/healthz` with a short timeout and brief positive memoization, returning quota metadata. */
export async function probeUpstreamHealth(upstreamUrl: string, opts?: { fresh?: boolean }): Promise<UpstreamProbe> {
  let upstreamHost = "";
  try {
    upstreamHost = new URL(upstreamUrl).host;
  } catch {}
  const now = Date.now();
  if (!opts?.fresh && cachedProbe && cachedProbe.url === upstreamUrl && cachedProbe.expiresAt > now && cachedProbe.probe.ok) {
    return cachedProbe.probe;
  }
  try {
    const res = await fetch(`${upstreamUrl}/healthz`, {
      method: "GET",
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) {
      cachedProbe = null;
      return { ok: false, upstreamHost };
    }
    let body: { daily_model_calls?: number; daily_model_cap?: number; quota_persisted?: boolean } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {}
    const probe: UpstreamProbe = {
      ok: true,
      upstreamHost,
      daily_model_calls: body.daily_model_calls,
      daily_model_cap: body.daily_model_cap,
      quota_persisted: body.quota_persisted,
    };
    cachedProbe = { url: upstreamUrl, probe, expiresAt: now + HEALTH_TTL_MS };
    return probe;
  } catch {
    cachedProbe = null;
    return { ok: false, upstreamHost };
  }
}

/** Convenience boolean wrapper around probeUpstreamHealth. */
export async function checkUpstreamHealth(upstreamUrl: string): Promise<boolean> {
  return (await probeUpstreamHealth(upstreamUrl)).ok;
}

/**
 * Forwards requests from jagro.vercel.app to the durable Beam workspace when healthy.
 * Returns false on upstream failure so GET routes fall back cleanly to saved results.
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
  if (body && body.length === 0) {
    body = undefined;
    headers["content-length"] = "0";
  }
  if (typeof req.headers.origin === "string" && req.headers.origin) {
    try {
      const parsedOrigin = new URL(req.headers.origin);
      headers.origin = parsedOrigin.host === req.headers.host ? new URL(upstreamUrl).origin : req.headers.origin;
    } catch {}
  }

  const timeoutMs = method === "GET" || method === "HEAD" ? 12_000 : 50_000;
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
    cachedProbe = null;
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(502, { "content-type": "application/json" }).end(
        JSON.stringify({ error: "Upstream workspace temporarily timed out. Please retry." }),
      );
      return true;
    }
    return false;
  }

  if ((method === "GET" || method === "HEAD") && upstreamRes.status >= 502) {
    cachedProbe = null;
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
