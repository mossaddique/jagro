import type { IncomingMessage, ServerResponse } from "node:http";
import { isBrowserState } from "./browser-state.ts";
import { demoActionsHandler } from "./demo-actions.ts";
import { openCausesRoute } from "./open-causes.ts";
import { handleResults } from "./results.ts";
import { speechRoute } from "./speech-route.ts";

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
  readBody: (req: IncomingMessage) => Promise<Buffer>;
}

export type RouteHandler = (ctx: RouteContext) => Promise<boolean> | boolean;

const healthRoute: RouteHandler = (ctx) => {
  if (ctx.method === "GET" && ctx.path.length === 1 && ctx.path[0] === "healthz") {
    ctx.json(ctx.res, 200, {
      ok: true,
      service: "jagro-web",
      uptime_s: Math.floor(process.uptime()),
      browser_state: isBrowserState(),
    });
    return true;
  }
  return false;
};

/** Unauthenticated routes checked before session auth (health probe and one-time upload links). */
export const PUBLIC_ROUTES: RouteHandler[] = [healthRoute];

/** Workspace routes checked after session auth and before built-in routes. */
export const WORKSPACE_ROUTES: RouteHandler[] = [demoActionsHandler, handleResults, speechRoute, openCausesRoute];

/** Run registered route handlers until one handles the request. */
export async function runRoutes(handlers: RouteHandler[], ctx: RouteContext): Promise<boolean> {
  for (const handler of handlers) {
    if (await handler(ctx)) return true;
  }
  return false;
}


