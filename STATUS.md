# Jagro Status on `next`

Updated: 2026-11-29 18:05 CET
Base commit from `main`: `3c196b4` (live deployment untouched; all active work happens strictly on branches).

## 1. What Is Merged Into `next`
- Baseline `main` (`3c196b4`): 6-stage pipeline (`Map`, `Perceive`, `Listen`, `Reconcile`, `Verify`, `Flag`), web workspace (`/`, `/new`, `/visits/:id`, `/open-causes`, `/results`, `/site`, `/u/:token`), walkthrough video intake and search, optional visit location, `112` unit tests, and `33` acceptance checks green.
- `STATUS.md` survival tracking initialized on `next` and pushed to `origin/next`.

## 2. What Is In Progress and On Which Branch

### Product, Contracts, and Handover Documentation
- `docs/product` (`jagro-worktrees/product`): `docs/PRODUCT.md` single journey for field consultant, homeowner, office planner, and downstream teams (Planning, Offer, Grid registration, Install crew), plus explicit inclusion or one-line exclusion reason for every capability across all nine studied builds.
- `docs/specs` (`jagro-worktrees/specs`): Per-feature specs in `specs/*.md` and cross-repo capability matrix.
- `docs/contracts` (`jagro-worktrees/contracts`): `docs/contracts/DATA_MODEL.md`, `API_ROUTES.md`, `EVENTS_AND_TYPES.md`, and `VOCABULARY.md`.
- `docs/handover` (`jagro-worktrees/docs-handover`): Root `AGENTS.md` (under 200 lines), `ARCHITECTURE.md`, `DESIGN.md`, `docs/DECISIONS.md`, `docs/RUNBOOK.md`, `docs/HANDOFF.md`, and `.env.example` with zero-key mock mode.

### Phase 1 Study Agents (`~/jagro-study/`)
- Completed with full reports and Chrome screenshots:
  - `aerolalit/visitproof` (`~/jagro-study/reports/aerolalit-visitproof.md`, 21 screenshots)
  - `rhaveen-sa/fieldproof-ai` (`~/jagro-study/reports/rhaveen-sa-fieldproof-ai.md`, 20 screenshots)
- Finishing reports and screenshots:
  - `YockerFX/site-visit-copilot` (iOS Simulator + web screenshots captured)
  - `fdddf/site-visit-copilot` (iOS Simulator running)
  - `berkayozdemr/onSiteAssist`
  - `tayyab5800/site-visit-copilot-bbh2026`
  - `yangpeduto/APHAN_Reonic`
  - `erfanul007/ReonSightAI`
  - `Rouxxel/repilot`

### Phase 2 Build Slice Branches
- `feat/guided-capture` (`jagro-worktrees/guided-capture`): Guided phone camera capture walking required slots with instant blur, dark, glare, and wrong-subject retake prompts.
- `feat/eval-20` (`jagro-worktrees/eval-20`): 20+ freshly generated evaluation visits with planted traps and deliberately bad photos, scored with code stages and live runs kept strictly separate.
- `feat/homeowner-chat` + `feat/homeowner-chat-ui`: Multi-turn guided homeowner conversation over SMS, WhatsApp, and mobile chat fallback.
- `feat/team-readiness` + `feat/team-readiness-ui`: Downstream readiness gates and blockers for Planning, Offer, Grid registration, and Install crew.
- `feat/outside-data` + `feat/outside-data-ui`: Pre-visit roof and address prefill working with zero keys (public open data + offline fixtures) and enhanced when keys are present.
- `feat/ios-sync-api` + `feat/ios-app`: Native SwiftUI consultant app (`ios/`) with guided capture, audio recording, offline cellar queue, and server sync.
- `feat/second-provider`: Unified `ModelProvider` interface across every model call, second provider implementation, dual-provider evals, and saved reply cassettes for zero-key demo replay.

## 3. Merge Queue & Next Gates
1. Land `docs/contracts` and `docs/product` + `docs/specs` into `next` after copy/design gate (`make check`).
2. Run independent QA agent per completed build slice (`git diff` audit, `make check`, real Chrome / iOS Simulator click-through against `docs/contracts/` and `docs/PRODUCT.md`).
3. Integration agent merges QA-passed slices sequentially into `next`, wiring shared routes in `packages/web/src/routes.ts` and `packages/web/src/server.ts`, running `make check` and full journey walk after every merge.
4. Design QC audit across all 6 screen states (`empty`, `loading`, `error`, `offline`, `partial`, `done`), 3 Stranger Tests (`docs/stranger-tests/`), and Fresh-Clone Test (<30 min target).

## 4. What a New Owner Should Do First If Picking This Up Cold
1. Clone the repository and check out `next`:
   ```bash
   git clone https://github.com/mossaddique/jagro.git
   cd jagro
   git checkout next
   ```
2. Run the full offline verification gate (zero npm install and zero keys needed):
   ```bash
   make check
   ```
3. Inspect unmerged in-flight branches on `origin`:
   ```bash
   git fetch --all
   git branch -r --sort=-committerdate
   ```
4. Read `docs/PRODUCT.md` and `docs/contracts/` (or on `origin/docs/product` and `origin/docs/contracts` if not yet merged), review each `feat/*` branch's `BRANCH_NOTES.md`, run `make check` on each branch, and merge into `next` without touching `main`.
