/**
 * Loads a visit folder: the checklist, the transcript, and the cached outputs of the
 * Perceive and Listen stages. Turns both kinds of output into one list of facts.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Checklist, Fact, Observations, Photo, Transcript, TranscriptFacts, Visit } from "./types.ts";

const IMAGE = /\.(jpe?g|png|webp|heic)$/i;
const OBS = ".observations.json";

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Photos that have a cached observations file, by file name. */
export function loadPhotos(dir: string): { photos: Photo[]; unperceived: string[] } {
  const folder = join(dir, "photos");
  if (!existsSync(folder)) return { photos: [], unperceived: [] };
  const names = readdirSync(folder).sort();
  const images = names.filter((n) => IMAGE.test(n));
  const photos: Photo[] = [];
  const seen = new Set<string>();
  for (const name of names.filter((n) => n.endsWith(OBS))) {
    const stem = name.slice(0, -OBS.length);
    const file = images.find((i) => i.replace(IMAGE, "") === stem) ?? `${stem}.jpg`;
    seen.add(stem);
    photos.push({ file, obs: readJson<Observations>(join(folder, name)) });
  }
  const unperceived = images.filter((i) => !seen.has(i.replace(IMAGE, "")));
  return { photos, unperceived };
}

/** Reads a visit from disk. Throws a plain message when a required file is missing. */
export function loadVisit(dir: string): Visit & { unperceived: string[]; hasFacts: boolean } {
  const checklistPath = join(dir, "checklist.json");
  if (!existsSync(checklistPath)) throw new Error(`No checklist.json in ${dir}. Put the checklist template to fill there.`);
  const checklist = readJson<Checklist>(checklistPath);
  const transcriptPath = join(dir, "transcript.json");
  const transcript = existsSync(transcriptPath) ? readJson<Transcript>(transcriptPath) : null;
  const { photos, unperceived } = loadPhotos(dir);

  const facts: Fact[] = [];
  for (const photo of photos) {
    if (!photo.obs.quality?.usable) continue;
    for (const o of photo.obs.observations ?? []) {
      facts.push({ key: o.fact, value: o.value, confidence: o.confidence, hedged: false, source: "photo", evidence: { type: "photo", ref: photo.file } });
    }
  }
  const factsPath = join(dir, "facts.json");
  const hasFacts = existsSync(factsPath);
  if (hasFacts && transcript) {
    for (const f of readJson<TranscriptFacts>(factsPath).facts ?? []) {
      const seg = transcript.segments[f.segment];
      // A fact whose quote is not in the segment it cites is dropped: it cannot be shown as evidence.
      if (!seg || !seg.text.toLowerCase().includes(String(f.quote).toLowerCase())) continue;
      facts.push({
        key: f.key, value: f.value, confidence: f.confidence, hedged: Boolean(f.hedged), source: "transcript",
        evidence: { type: "transcript", segment: f.segment, timeSeconds: seg.timeSeconds, quote: f.quote },
      });
    }
  }
  return { dir, checklist, transcript, photos, facts, unperceived, hasFacts };
}
