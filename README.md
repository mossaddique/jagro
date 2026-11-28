# Jagro: site visit copilot with verifiable evidence

Built at Big Berlin Hack, 28 to 29 November 2026. Track: Site Visit Copilot (Reonic).

An installer visits a home to plan solar, a battery, or a heat pump. The installer takes photos, talks to the owner, and fills a long checklist by hand. Critical details slip: an old meter cabinet, a roof that may contain asbestos, or a missing fuse box photo. Those missed details cause repeat visits and unexpected delays on installation day.

Jagro processes photos and conversations, fills the installer checklist, shows verifiable evidence for every field, and flags what is missing, contradictory, or risky. The name comes from "jago", meaning "stay awake" in Bengali and Hindi.

## Pipeline design

The pipeline runs across five stages. Each stage produces an independent output file so every answer can be inspected and each stage tested in isolation:

| Stage | Input | Output |
|---|---|---|
| 1. Perceive | Unsorted site photos | One observation file per photo: category, facts with confidence, image quality |
| 2. Listen | Spoken interview transcript | Extracted facts, each tied to its exact sentence and timestamp |
| 3. Reconcile | Photo observations, interview facts, checklist template | A value and one of four statuses per item: filled, missing, conflict, needs human |
| 4. Verify | Filled answers with cited evidence | Verification pass; answers unsupported by evidence are downgraded, never kept |
| 5. Flag | Reconciled checklist and risk rules | Actionable flags for the planner with severity level, explanation, and evidence |

Stages 3 and 5 execute as deterministic TypeScript code. Stages 0, 1, 2, and 4 use model adapters. Cloud mode spends at most `N + 2` model calls per new visit with `N` photos (`N` Perceive, `1` Listen, `1` Verify), plus `1` Map call per new checklist template. Outputs are cached on disk, so re-running, correcting, or viewing a visit spends zero outside calls.

When a photograph and the homeowner disagree, Jagro does not guess silently. It flags an explicit conflict, proposes the photo value, and displays both sources side by side for human review.

## Setup and installation

### Prerequisites

- Node.js 22.18 or higher (Node 24 recommended for native TypeScript stripping)
- Python 3.12 (for test harnesses and copy validation)

Jagro has zero runtime npm dependencies. The project runs directly on Node standard library modules (`node:http`, `node:fs`, `node:path`, `node:test`). You do not need to run `npm install` before starting the server.

### Basic commands

```bash
make check      # runs copy checks, design token checks, 67 unit tests, and 33 acceptance tests
make serve      # starts local web server at http://127.0.0.1:4173
make eval       # executes eval suite across test visits and writes evals/report.json
make fixture    # fills sample visit offline and generates out/v01.report.html
```

### Docker execution

You can also run Jagro inside a container:

```bash
docker build -t jagro .
docker run -p 4173:4173 jagro
```

With `docker-compose`:

```bash
docker compose up
```

## APIs, frameworks, and tools

Jagro integrates the following technologies across its pipeline, interface, and security posture:

- **Node.js (>=22.18)**: Native TypeScript execution without an external transpiler or build bundler.
- **Zero runtime dependencies**: Pure standard library implementation for high reliability, fast startup, and reduced security surface.
- **Google DeepMind Gemini**: Vision and text models for template mapping, photo perception, transcript extraction, and evidence verification (`N + 2` calls per new visit plus `1` Map call per new template).
- **Aikido**: Repository security scanner (scan runs once the GitHub remote is connected).
- **Distil Labs and llama.cpp**: Local inference path for offline cellar visits using quantized models (such as Qwen) and task-tuned Listen models.
- **design/tokens.css & Outfit typeface (OFL 1.1)**: Light-mode CSS tokens, self-hosted Outfit variable font (`JAGRO_TYPE=outfit`), and automated WCAG AA / colour-vision-deficiency checks (`scripts/check_design.py`).

### Partner integrations

These partner adapters are implemented behind `packages/providers` with stand-in HTTP tests and wired into the workspace server:

- **Gradium** (`packages/providers/src/gradium.ts`): Text-to-speech audio readout of "Before you leave the site" open checklist items via `GET /visits/:id/aloud`.
- **Vonage** (`packages/providers/src/vonage.ts`): Verify v2 two-factor authentication (2FA) sign-in routes (`/login`, `/verify`) for hosted mode (`JAGRO_HOSTED=1`).
- **Tavily** (`packages/providers/src/tavily.ts`): Search adapter and `rule-sources` CLI lookup script for official German regulatory standards and technical norms in `config/rules.json`.
- **ClickHouse** (`packages/providers/src/clickhouse.ts`): HTTPS plain-SQL adapter for storing visits on fill and querying overview counts with date filtering.

## Grouped test visits and synthetic data

Reonic provided three spoken consultation transcripts, one example checklist, and 48 ungrouped reference photos. Because the photos came as an ungrouped pool rather than labelled property sets, test visits in this repository pair grouped subsets of those photos with a transcript (they do not represent one single real house). In `evals/visits/`, scenarios `e01` to `e06` are hand-written offline code-stage fixtures, while `e07` to `e18` pair grouped AI-generated `Gemini_Generated_Image_` and reference photos from that pool with synthetic transcripts and synthetic checklists (`checklist.json` and `expected.json`). Fixture `v01` is also synthetic.

## Offline and local operation

Cellars and rural utility rooms often lack cellular signal. Jagro provides an offline execution path compatible with any local OpenAI-compatible endpoint, such as a `llama.cpp` server. The offline configuration and local testing plan are detailed in [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md).

## Limitations

- Photographic evidence can be ambiguous under direct glare, motion blur, or low lighting. Low-confidence findings are flagged as "needs human" rather than guessed.
- Risk rules provide heuristic assistance based on installer trade briefs. They do not replace a licensed electrician, structural engineer, or certified asbestos surveyor.
- Proprietary customer datasets are excluded from this repository.
- Live benchmark coverage in `evals/report.json` tests 12 synthetic multi-photo visits (`e07` to `e18`) alongside 6 offline code-stage scenarios (`e01` to `e06`). Uncached field runs with installers and local `llama-server` testing (task 9) remain open.

## Verification and test results

Verification covers three distinct levels:

| Test suite | Purpose | Current result |
|---|---|---|
| `make check` (unit tests) | 67 unit tests validating pipeline stages, request shapes, mock servers, caching, retry logic, network-outage guard, web routes, and partner adapters | 67 of 67 pass |
| `make accept` (acceptance tests) | 33 end-to-end command line checks on visit v01 validating statuses, evidence links, conflicts, and corrections | 33 of 33 pass |
| `make eval` (all 18 eval visits) | 6 offline code-stage scenarios (`e01` to `e06`, 0 calls) plus 12 live Gemini visits (`e07` to `e18`) recorded in `evals/report.json` | 96 of 97 values correct, 95 of 97 statuses correct, 4 of 4 conflicts caught, 25 of 25 flags found, 0 extra high flags, 0 answers without evidence, 3 honest failures kept |
| Live model call count (`e07` to `e18`) | Live Gemini calls recorded (`N + 2` per new visit plus `1` Map call on `e17`), replayable at `0` calls from disk cache | 49 live calls total (23 cached before network outage, 26 resumed from cache); offline replay matches `evals/report.json` with 0 calls |

Preserved failures in `evals/report.json`:
1. `e13-hedged-speaker` (`ownership`): expected `filled`, got `needs human` because the speaker hedged ("I think I'm the owner").
2. `e16-meter-reading-glare` (`ownership`): expected `filled`, got `needs human` because Verify downgraded `"Owner and primary residence"` when the transcript only stated ownership without primary residence.
3. `e15-tenant-listed` (`interests`): expected `["Heat pump"]`, got `["PV", "Heat pump"]` because the synthetic transcript requested both PV and a heat pump.

## Documentation

- [docs/LAUNCH.md](docs/LAUNCH.md): Local run steps and Render Free Web Service deployment instructions
- [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md): Two-minute walkthrough script following Reonic's four-step demonstration order
- [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md): Full pipeline architecture, schemas, and rule specifications
- [docs/UX.md](docs/UX.md): User personas, screens, and design rationale
- [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md): Offline setup and local model runner
- [docs/RUNBOOK.md](docs/RUNBOOK.md): Operational guide for development and evaluation
- [BRAND.md](BRAND.md): Writing guidelines and brand constraints
