import type { IncomingMessage, ServerResponse } from "node:http";
import { getQuotaStatus } from "../../providers/src/index.ts";
import { isBrowserState } from "./browser-state.ts";
import { demoActionsHandler } from "./demo-actions.ts";
import { guidedCaptureRoute } from "./guided-capture.ts";
import { locationRoute } from "./location-intake.ts";
import { openCausesRoute } from "./open-causes.ts";
import { handleResults } from "./results.ts";
import { siteRoute } from "./site-route.ts";
import { speechRoute } from "./speech-route.ts";
import { transcribeRoute } from "./transcribe-route.ts";
import { getUpstreamUrl, probeUpstreamHealth } from "./upstream-proxy.ts";
import { videoIntakeRoute } from "./video-intake.ts";

export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string[];
  method: string;
  root: string;
  dataDir: string;
  visitsDir: string;
  isOffline: boolean;
  isDemo: boolean;
  isHosted: boolean;
  isHostedDemo: boolean;
  send: (res: ServerResponse, status: number, body: string | Buffer, type?: string, extra?: Record<string, string>) => void;
  json: (res: ServerResponse, status: number, data: unknown) => void;
  redirect: (res: ServerResponse, to: string) => void;
  page: (title: string, body: string, here?: string) => string;
  readBody: (req: IncomingMessage, maxBytes?: number, tooLargeMessage?: string) => Promise<Buffer>;
}

export type RouteHandler = (ctx: RouteContext) => Promise<boolean> | boolean;

const healthRoute: RouteHandler = async (ctx) => {
  if (ctx.method === "GET" && ctx.path.length === 1 && ctx.path[0] === "healthz") {
    const upstream = getUpstreamUrl();
    const localQuota = getQuotaStatus();
    const probe = upstream ? await probeUpstreamHealth(upstream, { fresh: true }) : null;
    ctx.json(ctx.res, 200, {
      ok: true,
      service: "jagro-web",
      uptime_s: Math.floor(process.uptime()),
      mode: upstream ? (probe?.ok ? "live" : "fallback") : isBrowserState() ? "fallback" : "live",
      ...(probe ? { upstream_host: probe.upstreamHost } : {}),
      daily_model_calls: probe?.ok && typeof probe.daily_model_calls === "number" ? probe.daily_model_calls : localQuota.daily_model_calls,
      daily_model_cap: probe?.ok && typeof probe.daily_model_cap === "number" ? probe.daily_model_cap : localQuota.daily_model_cap,
      quota_persisted: probe?.ok && typeof probe.quota_persisted === "boolean" ? probe.quota_persisted : localQuota.quota_persisted,
      browser_state: isBrowserState(),
    });
    return true;
  }
  return false;
};

/** Unauthenticated routes checked before session auth (health probe, marketing site, and one-time upload links). */
export const PUBLIC_ROUTES: RouteHandler[] = [healthRoute, siteRoute];

/** Workspace routes checked after session auth and before built-in routes. */
export const WORKSPACE_ROUTES: RouteHandler[] = [demoActionsHandler, guidedCaptureRoute, handleResults, speechRoute, transcribeRoute, videoIntakeRoute, locationRoute, openCausesRoute];

/** Run registered route handlers until one handles the request. */
export async function runRoutes(handlers: RouteHandler[], ctx: RouteContext): Promise<boolean> {
  for (const handler of handlers) {
    if (await handler(ctx)) return true;
  }
  return false;
}


