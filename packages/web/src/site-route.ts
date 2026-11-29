import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { RouteContext } from "./routes.ts";

const safeFile = (s: string) => basename(s).replace(/[^A-Za-z0-9._-]/g, "_");

const ASSET_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  woff2: "font/woff2",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/**
 * Serves the static marketing site under /site (and /site/* assets) from the main web server
 * so both the workspace and marketing page live under one stable domain.
 */
export async function siteRoute(ctx: RouteContext): Promise<boolean> {
  if (ctx.method !== "GET" && ctx.method !== "HEAD") return false;
  if (ctx.path[0] !== "site") return false;

  const siteDir = join(ctx.root, "site");
  if (ctx.path.length === 1) {
    const htmlPath = join(siteDir, "index.html");
    if (!existsSync(htmlPath)) return false;
    const raw = readFileSync(htmlPath, "utf8");
    const withBase = raw.includes("<base ") ? raw : raw.replace("<head>", '<head>\n<base href="/site/">');
    const html = withBase.replace(/href="#/g, `href="${ctx.url.pathname}#`);
    ctx.send(ctx.res, 200, html, "text/html; charset=utf-8");
    return true;
  }

  if (ctx.path.length === 2) {
    const name = safeFile(ctx.path[1]);
    if (name === "tokens.css" || name === "components.css" || name === "favicon.svg") {
      const file = join(siteDir, name);
      if (existsSync(file)) {
        const ext = name.split(".").pop()!.toLowerCase();
        ctx.send(ctx.res, 200, readFileSync(file), ASSET_TYPES[ext] ?? "application/octet-stream", {
          "cache-control": "public, max-age=300",
        });
        return true;
      }
    }
  }

  if (ctx.path.length === 3 && ctx.path[1] === "fonts") {
    const name = safeFile(ctx.path[2]);
    const candidates = [join(siteDir, "fonts", name), join(ctx.root, "design", "fonts", name)];
    const hit = candidates.find((p) => existsSync(p));
    if (hit) {
      ctx.send(ctx.res, 200, readFileSync(hit), "font/woff2", { "cache-control": "public, max-age=86400" });
      return true;
    }
  }

  if (ctx.path.length === 3 && ctx.path[1] === "screens") {
    const name = safeFile(ctx.path[2]);
    const candidates = [join(ctx.root, "docs", "screens", name), join(siteDir, "screens", name)];
    const hit = candidates.find((p) => existsSync(p));
    if (hit) {
      const ext = name.split(".").pop()!.toLowerCase();
      ctx.send(ctx.res, 200, readFileSync(hit), ASSET_TYPES[ext] ?? "application/octet-stream", {
        "cache-control": "public, max-age=300",
      });
      return true;
    }
  }

  return false;
}
