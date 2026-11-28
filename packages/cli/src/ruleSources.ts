/**
 * Looks up authoritative source URLs for rules in config/rules.json using Tavily.
 * Only external rules whose source does not already start with "https://" are queried.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { lookupRuleSource, type TavilyItem } from "../../providers/src/tavily.ts";
import type { Rule } from "../../pipeline/src/flags.ts";

export const AUTHORITATIVE_DOMAINS = [
  "baua.de",
  "gesetze-im-internet.de",
  "umweltbundesamt.de",
  "vde.com",
  "bmwk.de",
  "mlw.baden-wuerttemberg.de",
  "baden-wuerttemberg.de",
  "allgaeunetz.com",
  "baunormenlexikon.de",
  "verwaltungsvorschriften-im-internet.de",
];

export const DISALLOWED_DOMAINS = [
  "1komma5.com",
  "immovance.de",
  "rheinpower.de",
  "dymbol.de",
  "weka.de",
];

export const RULE_QUERIES: Record<string, string> = {
  "asbestos-roof": "TRGS 519 Asbest Dach site:baua.de",
  "old-meter-cabinet": "VDE-AR-N 4100 Zählerschrank site:vde.com",
  "listed-building": "Denkmalschutz Photovoltaik site:baden-wuerttemberg.de OR site:gesetze-im-internet.de",
  "not-the-owner": "BGB 554 Mieter bauliche Veränderung Zustimmung site:gesetze-im-internet.de",
  "main-fuse-unknown": "VDE-AR-N 4100 TAB Hausanschlusskasten site:vde.com OR site:allgaeunetz.com",
  "new-tank-needed": "GEG Gebäudeenergiegesetz Warmwasserspeicher site:gesetze-im-internet.de OR site:bmwk.de",
  "neighbour-distance": "Wärmepumpe Lärm site:umweltbundesamt.de OR site:verwaltungsvorschriften-im-internet.de",
  "roof-obstacles": "VDI 6012 Verschattung Photovoltaik site:baunormenlexikon.de",
  "existing-systems": "14a EnWG steuerbare Verbrauchseinrichtungen site:gesetze-im-internet.de OR site:vde.com",
  "photo-quality": "DIN 18202 Toleranzen Hochbau site:baunormenlexikon.de",
};

const PREFERENCES: Record<string, RegExp[]> = {
  "asbestos-roof": [/baua\.de/i, /trgs[-_ ]?519/i],
  "old-meter-cabinet": [/vde\.com/i, /vde-ar-n-4100/i, /zaehler/i],
  "listed-building": [/baden-wuerttemberg\.de/i, /denkmalschutz/i],
  "not-the-owner": [/gesetze-im-internet\.de/i, /bgb/i],
  "main-fuse-unknown": [/vde\.com/i, /allgaeunetz\.com/i, /4100/i],
  "new-tank-needed": [/gesetze-im-internet\.de/i, /geg/i, /bmwk\.de/i],
  "neighbour-distance": [/umweltbundesamt\.de/i, /laerm/i, /verwaltungsvorschriften-im-internet\.de/i],
  "roof-obstacles": [/baunormenlexikon\.de/i, /vdi-6012/i],
  "existing-systems": [/gesetze-im-internet\.de/i, /enwg/i, /14a/i],
  "photo-quality": [/baunormenlexikon\.de/i, /din-18202/i],
};

function isDisallowedUrl(url: string): boolean {
  return DISALLOWED_DOMAINS.some((domain) => url.includes(domain));
}

function isAuthoritativeUrl(url: string): boolean {
  return AUTHORITATIVE_DOMAINS.some((domain) => url.includes(domain));
}

function pickBestUrl(ruleId: string, results: TavilyItem[], fallback: string): string {
  const prefs = PREFERENCES[ruleId] || [];
  const candidates = results.filter((r) => !isDisallowedUrl(r.url));

  // First pass: preference regex + authoritative domain, non-pdf
  for (const r of candidates) {
    if (isAuthoritativeUrl(r.url) && prefs.some((p) => p.test(r.url) || p.test(r.title))) {
      if (!r.url.endsWith(".pdf") && !r.url.includes(".pdf?")) {
        return r.url;
      }
    }
  }

  // Second pass: preference regex + authoritative domain (including pdf)
  for (const r of candidates) {
    if (isAuthoritativeUrl(r.url) && prefs.some((p) => p.test(r.url) || p.test(r.title))) {
      return r.url;
    }
  }

  // Third pass: any authoritative domain candidate
  for (const r of candidates) {
    if (isAuthoritativeUrl(r.url)) {
      return r.url;
    }
  }

  // Fourth pass: any non-disallowed candidate matching preference
  for (const r of candidates) {
    if (prefs.some((p) => p.test(r.url) || p.test(r.title))) {
      return r.url;
    }
  }

  return isDisallowedUrl(fallback) ? (candidates[0]?.url || fallback) : fallback;
}

export type UpdateResult = {
  total: number;
  updated: number;
  skipped: number;
  errors: string[];
};

/**
 * Reads the rules JSON file, looks up an authoritative source URL for each rule
 * lacking an https:// URL (excluding internal pipeline rules), and writes the verified URL into the file.
 */
export async function updateRuleSources(rulesPath: string, cacheDir: string): Promise<UpdateResult> {
  const raw = readFileSync(rulesPath, "utf8");
  const data = JSON.parse(raw) as { rules: Rule[] };

  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const rule of data.rules) {
    // Internal conflict rules remain with their internal source
    if (rule.id === "statement-contradicted" || rule.source === "pipeline") {
      skipped += 1;
      continue;
    }

    if (rule.source && rule.source.startsWith("https://")) {
      skipped += 1;
      continue;
    }

    const query = RULE_QUERIES[rule.id] || `${rule.topic} ${rule.text} site:gesetze-im-internet.de OR site:baua.de OR site:vde.com`;
    const res = await lookupRuleSource(query, cacheDir);

    if (!res.ok) {
      errors.push(`Rule ${rule.id}: ${res.reason}`);
      continue;
    }

    const url = pickBestUrl(rule.id, res.results, res.url);
    if (!url.startsWith("https://")) {
      errors.push(`Rule ${rule.id}: URL ${url} is not an https URL.`);
      continue;
    }

    rule.source = url;
    updated += 1;
  }

  if (updated > 0) {
    writeFileSync(rulesPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  return {
    total: data.rules.length,
    updated,
    skipped,
    errors,
  };
}
