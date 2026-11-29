# Jagro Status on `next`

Updated: 2026-11-29 18:22 CET
Base commit from `main`: `3c196b4` (live deployment untouched; all active work happens strictly on branches).

## 1. What Is Merged Into `next`
- Baseline `main` (`3c196b4`): 6-stage pipeline (`Map`, `Perceive`, `Listen`, `Reconcile`, `Verify`, `Flag`), web workspace (`/`, `/new`, `/visits/:id`, `/open-causes`, `/results`, `/site`, `/u/:token`), walkthrough video intake and search, optional visit location, `112` unit tests, and `33` acceptance checks green.
- Survival status tracking (`STATUS.md`) active on `origin/next`.

## 2. Phase 1 Competitive Study Progress (`~/jagro-study/reports/`)
- **6 of 9 completed, verified in real Google Chrome, and cleaned up**:
  1. `aerolalit/visitproof` (Unlicensed): `21/21` unit tests pass, `21` screenshots (`aerolalit-visitproof.md`).
  2. `rhaveen-sa/fieldproof-ai` (Unlicensed): `73/73` pytest pass, `20` screenshots (`rhaveen-sa-fieldproof-ai.md`).
  3. `berkayozdemr/onSiteAssist` (MIT with Reonic notice): `490/490` Vitest pass, `28` screenshots (`berkayozdemr-onSiteAssist.md`).
  4. `Rouxxel/repilot` (Apache-2.0): `111/111` pytest + `54/54` Vitest pass, `24` screenshots (`Rouxxel-repilot.md`).
  5. `erfanul007/ReonSightAI` (Unlicensed): `334` pytest + `210/210` Vitest pass, `26` screenshots (`erfanul007-ReonSightAI.md`).
  6. `tayyab5800/site-visit-copilot-bbh2026` (MIT): `49` pytest pass + Vite build pass, `19` screenshots (`tayyab5800-site-visit-copilot-bbh2026.md`).
- **3 of 9 finishing right now**:
  - `YockerFX/site-visit-copilot` (MIT, iOS + web screenshots captured)
  - `fdddf/site-visit-copilot` (Unlicensed, iOS Simulator active)
  - `yangpeduto/APHAN_Reonic` (MIT)

## 3. Active Branches In Progress (All Running in Parallel)
- `docs/product` (`Product Agent 1`): Writing `docs/PRODUCT.md` single 4-persona journey + 9-repo capability disposition table.
- `docs/specs` (`Product Agent 2`): Writing `specs/*.md` per-feature EARS specifications.
- `docs/contracts` (`Contracts Agent`): Writing `docs/contracts/{VOCABULARY,DATA_MODEL,API_ROUTES,EVENTS_AND_TYPES}.md`.
- `docs/handover` (`Docs Agent`): Writing `AGENTS.md` (<200 lines), `ARCHITECTURE.md`, `DESIGN.md`, `docs/DECISIONS.md`, `docs/RUNBOOK.md`, `docs/HANDOFF.md`, and `.env.example`.
- `feat/guided-capture` (`Builder A`): Phone guided camera walkthrough with blur, dark, glare, and wrong-subject retake checks.
- `feat/eval-20` (`Builder B`): 20+ fresh evaluation visits with planted traps, opaque filenames, and deliberately bad photos.
- `feat/homeowner-chat` (`Builder C1`) & `feat/homeowner-chat-ui` (`Builder C2`): Multi-turn guided homeowner follow-up over SMS, WhatsApp, and `/c/:token` mobile web.
- `feat/team-readiness` (`Builder D1`) & `feat/team-readiness-ui` (`Builder D2`): Readiness gates and blocker routing for `Planning`, `Offer`, `Grid registration`, and `Install crew`.
- `feat/outside-data` (`Builder E1`) & `feat/outside-data-ui` (`Builder E2`): Keyless public roof/solar/grid prefill (OSM + EU PVGIS + VNB table + offline seeds) with optional Google Solar / Tavily enhancement.
- `feat/ios-sync-api` (`Builder F1`) & `feat/ios-app` (`Builder F2`): Native SwiftUI iPhone app (`ios/JagroField.xcodeproj`) with guided capture, conversation recording, cellar offline queue, and server sync.
- `feat/second-provider` (`Builder G`): Unified `ModelProvider` interface, second provider (`openai-compat`), dual-provider evals, and saved reply cassettes for zero-key mock mode.

## 4. Next Immediate Merges Into `next`
1. Merge `docs/contracts`, `docs/product`, `docs/specs`, and `docs/handover` into `next` as soon as each passes `make check`.
2. Run independent QA subagents on each `feat/*` slice as it finishes, then merge QA-approved slices into `next` via the Integration agent with `make check` + full browser journey verification after every merge.
3. Run Design QC across all 6 states, 3 Stranger Tests (`docs/stranger-tests/`), and the <30-minute Fresh-Clone Test.

## 5. What a New Owner Should Do First
1. `git clone https://github.com/mossaddique/jagro.git && cd jagro && git checkout next`
2. Run `make check` (zero `npm install` and zero API keys required).
3. Run `git fetch --all && git branch -r --sort=-committerdate` to inspect every pushed `docs/*` and `feat/*` branch, check each branch's `BRANCH_NOTES.md`, and merge green QA-verified branches into `next` (never push to `main`).
