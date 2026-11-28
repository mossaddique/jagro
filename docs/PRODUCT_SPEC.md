# Product spec

## Stack

One TypeScript repository, so one person and one runbook can maintain it.

| Part | Choice | Why |
|---|---|---|
| Web app | `packages/web`: one Node file, server-rendered HTML, the tokens in `design/tokens.css`, no dependencies | Nothing to install, nothing to break on Monday |
| Storage | One folder per visit on disk; SQLite for runs and test results | Nothing to host; a visit is portable |
| Pipeline | `packages/pipeline`, pure functions per stage, with a command line in `packages/cli`. TypeScript run directly by Node, no build step, no dependencies | Each stage testable alone |
| Models | Gemini, behind one module that caches, counts and caps calls | Few calls, swappable provider |
| Voice, search, messaging, analytics | Gradium, Tavily, Vonage, ClickHouse, each behind an interface with an offline default | The temporary account ends after the event |

## Data shapes

A visit is a folder:

```
visits/<id>/
  checklist.json                    the template to fill, in Reonic's checklist shape
  transcript.json                   Reonic's transcript shape; a voice note is transcribed into it
  photos/<name>.jpg
  photos/<name>.observations.json   stage 1 output, also its cache
  facts.json                        stage 2 output, also its cache
  filled.json                       the result
```

**Checklist.** Reonic's shape, as in their checklist types file: `{name?, type, blocks}`;
a block and a segment have `name`, colours, an optional `conditionalAction`, and children.
An item has `id`, `type` and an optional `conditionalAction`. Checkbox, Radio and Image
items have `parts`, each with an `id` (a Radio or Checkbox part has `text`, an Image part
is an upload slot with `title` and `maxAttachments`). Other fillable types are Freetext and
Signature. Title, Description, PlannedLayout, Datasheets, ComponentList and CircuitPlan are
display-only and are never answered.

**Conditions.** `conditionalAction` is `{action: "show" | "hide", condition: {type:
"partFilled", filled, itemId, partId}}`. A hidden block hides its segments and items, a
hidden segment its items. Hidden elements are not filled and are left out of the result.
The parts of a hidden item count as not filled. Evaluate in display order, because a
condition may only point at an earlier element.

**Transcript.** `{meetingName, segments: [{timeSeconds, speaker, text}]}`. Real ones run to
hundreds of segments and are mostly small talk.

**Observations.** `{"category", "observations": [{"fact", "value", "confidence"}],
"quality": {"blur", "usable"}}`.

**Result, `filled.json`:**

```
{"items": {"<item id>": {"value", "partIds", "slots", "status", "evidence": [...], "confidence"}},
 "flags": [{"level": "high|medium|low", "topic", "text", "evidence": [...]}],
 "usage": {"model_calls", "search_calls", "cache_hits"}}
```

- `value` is what a person reads: the selected part's text for Radio, a list of part texts
  for Checkbox, the text for Freetext, a list of file names for Image, empty for Signature.
- `partIds` holds the selected part ids for Radio and Checkbox. `slots` maps an Image
  part id to its file names, never more than that slot's `maxAttachments`.
- Status is one of `filled`, `missing`, `conflict`, `needs human`. "Not applicable" is a
  person's decision; the pipeline proposes it only as `needs human` with the reason.
- An evidence entry is `{"type": "photo", "ref": "<file>"}`, `{"type": "transcript",
  "segment": <index>, "timeSeconds", "quote"}` where the quote appears word for word in
  that segment, or `{"type": "human", "ref"}`.

The fixture in `fixtures/visits/v01/` uses these shapes with made-up content. Reonic's own
files go in `data/reonic/`, which is git-ignored and never committed.

## The pipeline

Stages 3 and 5, the checklist engine, corrections, the report page, the scorer, the
command line and the provider module already exist in this repository and pass the unit
tests and the acceptance script. Extend them; do not rewrite them.

### Stage 0. Map the template (model, once per template)

Every installer builds their own checklist, so titles differ. One call per new template
produces `checklist.mapping.json` next to it (see `prompts/map_template.md`): which fact
answers each item, which values select each part, which photo category fills each slot.
The owner can edit that file. Until this stage exists, `config/mapping.json` matches by
title keywords, and unmatched items come out as Missing with the reason shown.

### Stage 1. Perceive (model, cached per photo)

One call per photo, or one call per small batch, with a response schema. The model returns
the category (roof, meter cabinet, house connection, heat pump location, existing systems,
access, other), a list of facts with confidence, and a quality reading. It does not see
the checklist and does not answer checklist questions. Its job is to say what is in the
picture. Blurred or unusable photos are kept, marked, and never used as evidence.

### Stage 2. Listen (model, cached per transcript)

One call. Returns facts, each with the segment index and the exact words it came from,
and who said it. Real transcripts are long and mostly small talk, so first drop segments
with no domain terms in code, and send only the rest with their indexes. A voice note is
transcribed into the same shape first. Hedged statements ("I think", "probably") are marked as
guesses.

### Stage 3. Reconcile (code)

For each visible item, in checklist order:

1. Evaluate `conditionalAction` on blocks, segments and items in display order. Hidden
   and display-only items are omitted.
2. Collect candidate values from observations and facts through the mapping (the
   template's `checklist.mapping.json` if present, otherwise `config/mapping.json`).
3. One source, confident: `filled`. No source: `missing`. Sources that disagree:
   `conflict`, with the photo-based value proposed and every source cited. A single source
   below the confidence threshold, or a guess: `needs human`.
4. Image items: assign usable photos to each slot by category and slot title, within
   `maxAttachments`. No usable photo at all makes the item `missing`. Some photos but an
   empty required slot makes it `needs human`, naming the slot.
5. Signature items are always left empty.

An item is never `filled` without evidence. A value that is not one of the item's options
is never written.

### Stage 4. Verify (model, one call per visit)

All filled and conflict answers go in one request with their cited evidence. The model
answers one question per item: does this evidence support this value? Unsupported answers
are downgraded to `needs human` with the reason. The verifier can only downgrade; it never
writes a value.

### Stage 5. Flag (code)

Rules in `config/rules.json`, each with an id, a condition over observations, facts and
item states, a level, the text for the planner, and a source link. Starting set, from the
brief:

| Rule | Fires when | Level |
|---|---|---|
| Possible asbestos | Roof covering is corrugated fibre cement | high |
| Old meter cabinet | Wooden board, screw fuses, or no free space | high |
| Main fuse unknown | No usable photo of the house connection box | medium |
| New tank needed | Heat pump wanted and no hot water tank | medium |
| Neighbour distance | Outdoor unit under 5 m from a neighbour | medium |
| Roof obstacles | Chimney, skylight, dormer or dish seen | low |
| Existing systems | PV, solar thermal or wallbox present | low |
| Photo quality | A photo is blurred or unusable | low |
| Statement contradicted | Any item in `conflict` | medium |

A flag survives a human correction of the item unless the person dismisses the flag itself.
Ask Reonic's experts on site for more rules and add them here with their name as the
source. That list is the part of this product nobody can copy from the internet.

### Corrections

`correct` sets an item's value and status `filled`, appends human evidence, and reruns
stages 3 and 5 for dependent items only. Adding a photo runs stage 1 for that photo and
then stages 3 to 5. No other photo is re-perceived.

## Command line

| Command | Result |
|---|---|
| `jagro fill --visit <dir> [--offline] [--map] --out <file>` | Runs the pipeline. Model stages run only for what is not saved yet. With `--offline` it uses saved observations and facts and makes no outside call. `--map` maps a new template with one model call |
| `jagro correct --in <file> --item <id> --value <json> --out <file>` | Applies a human correction |
| `jagro report --in <file> --out <file.html>` | Writes the evidence report as one HTML page |
| Add a photo | Put the file in the visit's `photos/` folder (or use the workspace) and run `fill` again. Only the new photo is read |
| `jagro eval --visits <dir>` | Scores the pipeline on visits with known answers and writes `evals/report.json` |
| `jagro gen-visit --out <dir> --plant <fault,...>` | Generates a made-up visit with planted faults and its expected answers. Not built yet |

## Call budget

| Operation | Outside calls allowed |
|---|---|
| Reconcile, flag, correct a field, open or view a checklist | 0 |
| Perceive | 1 model call per photo at most, once; cached by file hash |
| Listen | 1 model call per transcript, once; cached by text hash. Only lines with a domain term, plus their question, are sent. In local mode: one short call per such line |
| Verify | 1 model call per visit; rerun only when an answer or its evidence changed |
| A whole new visit with N photos | N + 2 model calls at most |
| A checklist template seen for the first time | 1 more model call, once |
| Rule sources | Looked up once per rule when the rule is written, stored in `config/rules.json`. Never at fill time |
| Background work, polling | 0 |

One module makes, caches, counts and caps every outside call. Every command result includes
`usage`. Daily caps live in `config/models.json`.

## Evals

- `jagro gen-visit` writes a transcript, photos (generated images) and the expected
  `filled.json`. The faults to plant: asbestos roof, old cabinet, missing photo, photo and
  owner disagree, blurred photo, no heat pump interest (the heat pump block must vanish),
  owner hedges, two photos disagree.
- At least 12 visits. The owner reads three of them before the numbers are trusted.
- `jagro eval` reports: field accuracy, flag recall and precision by level, conflicts
  found out of conflicts planted, share of filled answers with no valid evidence, and
  calls per visit. It also lists every failure, because the demo asks for known failures.
- The README and the site quote only numbers from `evals/report.json`.

## The workspace

| Screen | Shows | Primary action |
|---|---|---|
| New visit | Drop photos, paste a transcript or record a voice note, pick a checklist | Fill checklist |
| Checklist | Each item with value, status as a word, and its evidence beside it: the photo thumbnail or the quoted sentence | Confirm or correct |
| Conflicts and gaps | Only the items that need a person, most serious first | Resolve |
| Flags | Level, reason, evidence, source link | Mark as seen |
| Photo slots | Photos grouped by slot; unusable ones set apart with the reason | Move photo |
| Test results | The eval table and the list of known failures | none |

## Build waves

| Wave | Target | Done when |
|---|---|---|
| 1 | Sat 21:00 | The Perceive, Listen and Map adapters work on Reonic's photos, transcripts and templates; the checklist screen shows a real visit with evidence beside every answer; `python3 scripts/accept.py` still passes |
| 2 | Sun 01:30 | Real photos, a real transcript and a real checklist template from `data/reonic/` go in and a filled checklist comes out; verify stage on; corrections and add-photo work in the workspace; 12 generated visits and a real eval report |
| 3 | Sun 09:00 to 12:00 | Voice note in (Gradium), rule sources (Tavily), Aikido scan, pitch deck, backup recording, final gate |
| Stretch | after the final gate | Vonage text for a missing photo, then ClickHouse results view |

## Video and demo

Follow the demo order in `docs/BRIEF.md`. Use a visit that contains the asbestos roof and
the old cabinet. End on the eval table and two honest known failures.
