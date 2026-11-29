# Jagro: site visit copilot with verifiable evidence

- Live app: [https://jagro.vercel.app](https://jagro.vercel.app)
- Site: [https://jagro.vercel.app/site](https://jagro.vercel.app/site)
- Demo video: [https://youtu.be/xp1PBJ1WUX8](https://youtu.be/xp1PBJ1WUX8)

## Partner technologies

Every external partner connects through isolated adapters in `packages/providers` with local fallbacks, mock tests, and disk caching:

| Partner | Role | Works on the live app | Details |
|---|---|---|---|
| Gemini | Multimodal perception, spoken listening, audio transcription, and grounded verification | Yes | Live API calls with strict JSON schemas and disk cache; replaying cached visits costs 0 outside calls |
| Gemini Files API | Walkthrough video intake (moments and transcript) | Yes | Uploads mp4, mov, or webm up to 100 MB (3 min), runs one schema-validated video review call, captures still frames in the browser, and deletes the remote file afterwards |
| Browser Geolocation | Optional visit location and coordinates | Yes | Checked Google Maps Platform (not enabled on this account); uses an optional plain address field plus browser geolocation coordinates with no third-party provider |
| Tavily | Verified regulatory standards and technical norms lookup | No | Used offline/CLI for regulatory lookup (DIN VDE, TRGS, TAB); not called during live app requests |
| Aikido | Repository security analysis and upload route security audit | No | Repository and upload route security audit; not called at runtime on the live app |
| Gradium | Spoken readout of open items before leaving the site | Yes | Live text-to-speech readout at `Read aloud` (`POST /visits/:id/aloud`) with disk cache |
| Vonage | Two-factor SMS sign-in | Yes | Office sign-in link in the footer (`/login`) opens two-factor SMS verification and sends codes to this demo account's registered number while the rest of the app stays open; set `JAGRO_REQUIRE_AUTH=1` (or unset `JAGRO_PUBLIC_LIVE`) to make sign-in mandatory |
| ClickHouse | Columnar event store for visits, evaluations, and Loop 3 ledger | Yes | Live event storage powering `/open-causes` and visit saves; local disk fallback |

Built at Big Berlin Hack, 28 to 29 November 2026. Track: Site Visit Copilot (Reonic). Repository: [https://github.com/mossaddique/jagro](https://github.com/mossaddique/jagro).

When a solar, battery, or heat pump installer visits a property, they take site photographs, discuss technical requirements with the homeowner, and complete a detailed technical checklist. On busy visits, critical items slip through: an unreadable electricity meter, an outdated meter cabinet, or a missing photograph of the house connection fuse box (HAK). Overlooked hazards, like corrugated fibre cement roofs that may contain asbestos, create expensive delays on installation day.

Jagro processes site photographs and spoken consultations, completes the technical checklist, provides verifiable evidence for every field, and flags missing, contradictory, or hazardous conditions before the installer leaves the property.

The name comes from "jago", meaning "stay awake" in Bengali and Hindi.

## Three-loop architecture

Jagro organizes the site visit workflow into three feedback loops that connect the field consultant, the desk planner, and the installation company:

### Loop 1: On-site capture and fast verification (Field consultant)

- Operates directly during the property inspection on phone or tablet.
- Ingestion costs at most `N + 2` model calls per new visit with `N` photos (`N` Perceive calls, `1` Listen call, `1` Verify call), plus `1` Map call per new checklist template. All results cache to disk.
- **Before you leave the site**: Prioritizes open items by seriousness (high safety flags first, then missing mandatory photos, then unconfirmed facts).
- **Gradium voice audio replay**: Field consultants can tap audio replay (`GET /visits/:id/aloud`) to hear open checklist items spoken aloud before driving away.
- **Signed homeowner upload link (`/u/:token`)**: Generates a secure, signed token link so a customer can upload an attic or utility room photo later, landing directly in the assigned checklist slot.

### Loop 2: Desk review and conflict resolution (Technical planner)

- Operates in the office to prepare installation orders and grid applications.
- **Verifiable evidence grid**: Every answered item cites its exact proof: an image thumbnail opening the full photo, or an exact quoted sentence with audio timestamp. No answer is filled without evidence.
- **Side-by-side conflict resolution**: When a photograph and spoken transcript disagree (for example, the homeowner says clay tiles, but the photo shows corrugated fibre cement sheets), Jagro flags an explicit conflict and proposes the photo observation. A human planner reviews both sources and confirms the value. Jagro locks the field as "Decided by a person".
- **Safety and compliance flags**: Automated risk engine checks German technical regulations (TRGS 519 for asbestos risk, DIN VDE and TAB 2023 for outdated screw-fuse meter cabinets, TA Laerm for heat pump distances) to prevent installation aborts.
- **Interactive hosted demo**: Seeded with the `reonic-01` test bundle, supporting live conflict resolution, slot reorganization, and one-click demo state reset.

### Loop 3: Company learning and root-cause ledger (Management and engineering)

- Connects operational corrections back to system improvements.
- **Correction-to-open-causes ledger (`/open-causes`)**: Every human override and conflict resolution is recorded into ClickHouse (`jagro_item_events`) with its assigned root cause (such as glare on meter glass, conflicting homeowner statement, or non-standard roof material).
- Provides quantitative feedback to refine extraction prompts, tune checklist conditions, and update risk rules across the installation company.

## Evaluation results and honest metrics

Notice regarding test visits: The test visits in this repository pair ungrouped reference photographs provided by Reonic with consultation transcripts. They do not represent one single real house.

Evaluation numbers are reported across three distinct cohorts. We never combine these into a single misleading ratio:

### Cohort A: 6 offline code-stage visits (`e01` to `e06`)

- Evaluates deterministic TypeScript pipeline logic: conditions, reconciliation, conflict detection, and verify downgrade handlers.
- Total checklist items checked: 40 items.
- Model calls spent: 0 outside calls.
- Accuracy: 40 of 40 values and statuses match expected results (100% deterministic test pass).

### Cohort B: 12 live Gemini visits (`e07` to `e18`)

- Evaluates end-to-end multimodal extraction using live Gemini models on grouped multi-photo visits (3 to 7 items per visit).
- Total checklist items checked: 57 items.
- Value accuracy: 57 of 57 values match expected answers (100% match after `e15` answer-key correction where the synthetic transcript requested both photovoltaic panels and a heat pump).
- Status accuracy: 55 of 57 statuses match expected answers. The 2 status differences represent intentional safety decisions:
  1. `e13-hedged-speaker`: The homeowner said "I think I'm the owner", so Jagro declined to fill and kept the item as `needs human`.
  2. `e16-meter-reading-glare`: The transcript mentioned ownership without confirming primary residence, so Verify downgraded status to `needs human`.
- Conflict detection: 4 of 4 planted conflicts detected with correct photo proposals.
- Risk detection: 25 of 25 expected risk flags identified with zero extra high flags.
- Grounding verification: 0 items filled without verifiable evidence.
- Model call efficiency: 49 live Gemini calls recorded (23 initial plus 26 resumed); re-running from disk cache costs 0 model calls.

### Cohort C: `reonic-01` 62-item Reonic checklist (55 answers plus 7 signatures)

- Evaluates comprehensive real-world installer checklist coverage from paired Reonic materials.
- 29 items filled with verifiable evidence.
- 20 items open, directing the installer to verify necessary details on site.
- 6 items flagged as "needs a person" due to ambiguous observations.
- 4 risk flags raised for planner review.
- Documented weaknesses kept visible:
  1. Meter cabinet number remained missing despite extracted meters and merge.
  2. Hot water note was routed to an alternative free-text field.
  3. Solar thermal negative was not inferred from silence.

## Setup and local operation

### Requirements

- Node.js 22.18 or higher (Node 24 recommended for direct TypeScript execution)
- Python 3.12 (for acceptance testing and brand copy checks)
- Zero runtime npm dependencies: runs entirely on Node standard library modules (`node:http`, `node:fs`, `node:path`, `node:test`).

### Standard commands

```bash
make check      # runs copy check, design token check, 67 unit tests, and 33 acceptance tests
make serve      # starts local workspace at http://127.0.0.1:4173
make accept     # executes 33 acceptance checks against fixture visit v01
make eval       # executes eval suite across test visits and updates evals/report.json
make fixture    # runs offline fill on fixture v01 and creates out/v01.report.html
```

### Local offline operation

Utility cellars and rural basements frequently lack mobile reception. Jagro operates fully offline by loading cached stage outputs or by connecting to a local OpenAI-compatible inference server (such as `llama.cpp` running Qwen models). Refer to [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md) for offline setup instructions.

### Docker execution

```bash
docker build -t jagro .
docker run -p 4173:4173 jagro
```

Or using Docker Compose:

```bash
docker compose up
```

## Documentation index

- [docs/LAUNCH.md](docs/LAUNCH.md): Deployment guide and operational parameters
- [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md): Timed two-minute walkthrough script following Reonic demonstration flow
- [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md): Full pipeline specification, schemas, and rule definitions
- [docs/UX.md](docs/UX.md): User interface workflows, personas, and screen requirements
- [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md): Offline setup and local model runner
- [docs/RUNBOOK.md](docs/RUNBOOK.md): Developer guide, test commands, and maintenance notes
- [BRAND.md](BRAND.md): Copy rules and brand constraints
