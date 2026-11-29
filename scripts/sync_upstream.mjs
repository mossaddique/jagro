#!/usr/bin/env node
/**
 * Single source of truth helper for the Beam upstream URL.
 * Reads (or updates when given a URL argument) config/upstream.json and regenerates vercel.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(ROOT, "config", "upstream.json");
const vercelPath = join(ROOT, "vercel.json");

const arg = process.argv[2]?.trim().replace(/\/+$/, "");
const current = JSON.parse(readFileSync(configPath, "utf8"));
const url = arg || current.beam_upstream_url.trim().replace(/\/+$/, "");

if (!/^https:\/\/[a-z0-9.-]+$/i.test(url)) {
  console.error(`Invalid beam_upstream_url: ${url}`);
  process.exit(1);
}

if (arg && arg !== current.beam_upstream_url) {
  writeFileSync(configPath, JSON.stringify({ beam_upstream_url: url }, null, 2) + "\n");
}

const vercelConfig = {
  $schema: "https://openapi.vercel.sh/vercel.json",
  rewrites: [
    {
      source: "/upload-proxy/:match*",
      destination: `${url}/:match*`,
    },
  ],
  headers: [
    {
      source: "/",
      headers: [
        { key: "cache-control", value: "no-store, no-cache, must-revalidate" },
      ],
    },
    {
      source: "/upload-proxy/:match*",
      headers: [{ key: "x-vercel-enable-rewrite-caching", value: "0" }],
    },
  ],
};

writeFileSync(vercelPath, JSON.stringify(vercelConfig, null, 2) + "\n");
console.log(`Synced upstream: ${url}`);
