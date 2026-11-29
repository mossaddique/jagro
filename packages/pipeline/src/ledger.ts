import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { saveItemEventsToClickHouse } from "../../providers/src/clickhouse.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export type FirstFillEvent = {
  type: "first_fill";
  visitId: string;
  itemId: string;
  label: string;
  status: string;
  wasOpen: boolean;
  value: unknown;
  ts: string;
};

export type HumanCorrectionEvent = {
  type: "human_correction";
  visitId: string;
  itemId: string;
  label: string;
  fromStatus: string;
  fromValue: unknown;
  toValue: unknown;
  phrase: string;
  ts: string;
};

export type LedgerEvent = FirstFillEvent | HumanCorrectionEvent;

export type LearnedRule = {
  id: string;
  itemId: string;
  label: string;
  phrase: string;
  option: string;
  visitId: string;
  evidenceQuote: string;
  createdAt: string;
  active: boolean;
};

export function getLedgerDir(): string {
  return process.env.JAGRO_DATA_DIR || join(ROOT, "data");
}

function ensureDir(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

export function logLedgerEvent(event: LedgerEvent, opts: { syncClickHouse?: boolean } = {}) {
  if (process.env.JAGRO_DEMO_MODE || process.env.JAGRO_DEMO === "1" || process.env.JAGRO_READ_ONLY) return;
  const dir = getLedgerDir();
  ensureDir(dir);
  appendFileSync(join(dir, "ledger.jsonl"), JSON.stringify(event) + "\n", "utf8");
  if (opts.syncClickHouse && process.env.JAGRO_OFFLINE !== "1") {
    saveItemEventsToClickHouse([event]).catch(() => {});
  }
}

export function loadLearnedRules(): LearnedRule[] {
  const file = join(getLedgerDir(), "learned.json");
  if (!existsSync(file)) return [];
  try {
    return JSON.parse(readFileSync(file, "utf8")) as LearnedRule[];
  } catch {
    return [];
  }
}

export function saveLearnedRules(rules: LearnedRule[]) {
  if (process.env.JAGRO_DEMO_MODE || process.env.JAGRO_READ_ONLY) return;
  const dir = getLedgerDir();
  ensureDir(dir);
  writeFileSync(join(dir, "learned.json"), JSON.stringify(rules, null, 2), "utf8");
}

export function learnMapping(rule: Omit<LearnedRule, "id" | "createdAt" | "active">) {
  const rules = loadLearnedRules();
  const id = Math.random().toString(36).slice(2, 10);
  const newRule: LearnedRule = { ...rule, id, createdAt: new Date().toISOString(), active: true };
  rules.push(newRule);
  saveLearnedRules(rules);
  return newRule;
}

export function undoLearnedMapping(id: string) {
  const rules = loadLearnedRules();
  let found = false;
  for (const r of rules) {
    if (r.id === id && r.active) {
      r.active = false;
      found = true;
    }
  }
  if (found) saveLearnedRules(rules);
}
