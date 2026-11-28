/**
 * Looks up authoritative source URLs for rules in config/rules.json using Tavily.
 * Only rules whose source does not already start with "https://" are queried.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { lookupRuleSource, type TavilyItem } from "../../providers/src/tavily.ts";
import type { Rule } from "../../pipeline/src/flags.ts";

export const RULE_QUERIES: Record<string, string> = {
  "asbestos-roof": "TRGS 519 Asbest Dach BAuA",
  "old-meter-cabinet": "VDE-AR-N 4100 Zählerschrank TAB Niederspannung",
  "listed-building": "Denkmalschutz Photovoltaik Wärmepumpe Genehmigung Denkmalschutzgesetz",
  "not-the-owner": "Zustimmung Eigentümer Photovoltaik Wärmepumpe Mietrecht BGB",
  "main-fuse-unknown": "VDE-AR-N 4100 TAB Hausanschlusskasten Hauptsicherung",
  "new-tank-needed": "GEG DIN EN 12831 Warmwasserspeicher Wärmepumpe",
  "neighbour-distance": "TA Lärm Abstand Luft-Wärmepumpe Nachbargrundstück Schallschutz",
  "statement-contradicted": "DIN EN 16247 Bestandsaufnahme Plausibilitätsprüfung Vor-Ort-Audit",
  "roof-obstacles": "DIN EN 1991 VDI 6012 Dachaufbauten Verschattung Photovoltaik",
  "existing-systems": "EnWG 14a steuerbare Verbrauchseinrichtungen VDE-AR-N 4100 Bestandsanlagen",
  "photo-quality": "DIN 18202 Fotodokumentation Bestandsaufnahme Qualitätssicherung",
};

const PREFERENCES: Record<string, RegExp[]> = {
  "asbestos-roof": [/baua\.de/i, /trgs[-_ ]?519/i],
  "old-meter-cabinet": [/vde[-.]/i, /tab/i],
  "listed-building": [/denkmalschutz/i],
  "not-the-owner": [/bgb/i, /mietrecht/i, /eigent[uü]mer/i],
  "main-fuse-unknown": [/vde[-.]/i, /tab/i, /tar/i],
  "new-tank-needed": [/12831/i, /geg/i, /waermepumpe/i],
  "neighbour-distance": [/ta[-_ ]?laerm/i, /bimschg/i, /abstand/i],
  "statement-contradicted": [/16247/i, /energieaudit/i, /plausibil/i],
  "roof-obstacles": [/vdi/i, /1991/i, /verschattung/i],
  "existing-systems": [/enwg/i, /14a/i, /vde/i],
  "photo-quality": [/din/i, /toleranz/i, /qualit/i],
};

function pickBestUrl(ruleId: string, results: TavilyItem[], fallback: string): string {
  const prefs = PREFERENCES[ruleId] || [];
  for (const r of results) {
    if (prefs.some((p) => p.test(r.url) || p.test(r.title))) {
      if (!r.url.endsWith(".pdf") && !r.url.includes(".pdf?")) {
        return r.url;
      }
    }
  }
  for (const r of results) {
    if (prefs.some((p) => p.test(r.url) || p.test(r.title))) {
      return r.url;
    }
  }
  return fallback;
}

export type UpdateResult = {
  total: number;
  updated: number;
  skipped: number;
  errors: string[];
};

/**
 * Reads the rules JSON file, looks up an authoritative source URL for each rule
 * lacking an https:// URL, and writes the verified URL into the file.
 */
export async function updateRuleSources(rulesPath: string, cacheDir: string): Promise<UpdateResult> {
  const raw = readFileSync(rulesPath, "utf8");
  const data = JSON.parse(raw) as { rules: Rule[] };

  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const rule of data.rules) {
    if (rule.source && rule.source.startsWith("https://")) {
      skipped += 1;
      continue;
    }

    const query = RULE_QUERIES[rule.id] || `${rule.topic} ${rule.text} DIN VDE`;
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
