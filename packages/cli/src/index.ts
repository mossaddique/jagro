#!/usr/bin/env node
/**
 * The jagro command line. Every command prints plain errors and exits 1 on failure.
 *
 *   jagro fill --visit <dir> [--offline] [--map] --out <file>
 *   jagro correct --in <file> --item <id> --value <json> --out <file>
 *   jagro report --in <file> --out <file.html>
 *   jagro eval --visits <dir> [--out <file>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fill } from "../../pipeline/src/fill.ts";
import { report } from "../../pipeline/src/report.ts";
import { score } from "../../pipeline/src/score.ts";
import type { Filled } from "../../pipeline/src/types.ts";

function args(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const next = argv[i + 1];
    out[argv[i].slice(2)] = next === undefined || next.startsWith("--") ? true : (i++, next);
  }
  return out;
}

function need(a: Record<string, string | true>, name: string): string {
  const v = a[name];
  if (typeof v !== "string") throw new Error(`Missing --${name}.`);
  return v;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, text);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const a = args(rest);
  if (command === "fill") {
    const filled = await fill(need(a, "visit"), { offline: a.offline === true, map: a.map === true });
    write(need(a, "out"), JSON.stringify(filled, null, 2));
    const by = (s: string) => Object.values(filled.items).filter((i) => i.status === s).length;
    console.log(`${by("filled")} filled, ${by("conflict")} conflict, ${by("needs human")} need a person, ${by("missing")} missing, ${filled.flags.length} flags. Outside calls: ${filled.usage.model_calls + filled.usage.search_calls}.`);
  } else if (command === "correct") {
    const before = JSON.parse(readFileSync(need(a, "in"), "utf8")) as Filled;
    const item = need(a, "item");
    if (!(item in before.items)) throw new Error(`No item "${item}" in this checklist. Item ids: ${before.order.join(", ")}.`);
    let value: unknown;
    try { value = JSON.parse(need(a, "value")); } catch { value = need(a, "value"); }
    const after = await fill(before.visit, { offline: true, overrides: { ...before.overrides, [item]: value } });
    write(need(a, "out"), JSON.stringify(after, null, 2));
    console.log(`"${after.items[item].title}" set to ${JSON.stringify(after.items[item].value)} by a person. No outside call was made.`);
  } else if (command === "report") {
    const filled = JSON.parse(readFileSync(need(a, "in"), "utf8")) as Filled;
    const out = need(a, "out");
    write(out, report(filled, dirname(resolve(out))));
    console.log(`Report written to ${out}.`);
  } else if (command === "eval") {
    const s = await score(need(a, "visits"));
    if (typeof a.out === "string") write(a.out, JSON.stringify(s, null, 2));
    console.log(JSON.stringify({ ...s, failures: s.failures.length }, null, 2));
  } else {
    console.log("Commands: fill, correct, report, eval. See docs/PRODUCT_SPEC.md.");
    process.exit(command ? 1 : 0);
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
