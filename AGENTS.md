# Instructions for coding agents

Read `README.md`, `docs/BRIEF.md`, `docs/PRODUCT_SPEC.md`, `acceptance/ACCEPTANCE.md`,
`fixtures/visits/v01/`, `config/rules.json` and `docs/GOOGLE_ACCOUNT_NOTES.md` before
writing code.

## What already exists

Read `docs/HANDOFF.md` first. In short: `packages/pipeline` (checklist engine, the four
model stages, Reconcile, Flag, corrections, report, scorer), `packages/providers` (the one
module for outside calls), `packages/cli`, `packages/web` (the workspace), `config/`,
`prompts/`, `tests/`, `evals/` and `distil/` are working code. `make check` passes. Extend
them; do not rewrite or restructure them without the owner's agreement. The model stages
have only been run against a stand-in server: the first real task is to run them on
Gemini and fix what that shows.

## Contract

- The data shapes, the five stages and the command line in `docs/PRODUCT_SPEC.md` are
  fixed. Change them only with the owner's agreement.
- An item is never `filled` without evidence that exists. A transcript quote must appear
  word for word in the segment it cites. A value must be one of the item's options.
- Reconcile and flag are plain code with unit tests and no model call. Perceive never sees
  the checklist. Verify can only downgrade an answer.
- A conflict is shown as a conflict with every source. It is never resolved silently.
- Reonic's data goes in `data/reonic/`, which is git-ignored. Never commit it, never paste
  it into docs, and use it only for this event.

## Acceptance: how we know it works

- `python3 scripts/accept.py` (also `make accept`) drives the product through its command
  line on a made-up visit and compares with `fixtures/expected/`. All of it must pass
  before submission, and each wave has a gate in `acceptance/ACCEPTANCE.md`.
- `scripts/accept.py`, `fixtures/` and `fixtures/expected/` belong to the owner. Agents do
  not edit them. If an expectation looks wrong, stop and say why.
- Never special-case a fixture: no file-name checks, no hard-coded answers. The owner will
  run the same commands on a visit you have not seen.
- A feature that does not pass its gate is hidden from the interface and listed as not
  built. It is never shown half-working.

## Few outside calls, by design

The call budget in `docs/PRODUCT_SPEC.md` is a requirement. Reconcile, flag, correct and
view make no outside call. A new visit with N photos costs at most N + 2 model calls, once.
Everything a model returns is cached on disk by content hash. Nothing polls or calls out in
the background. One module makes, caches, counts and caps every outside call; no other file
may call a provider directly.

## Use what Antigravity and Gemini do natively

- **Planner and workers.** The session runs in Orchestrator mode: the planner plans and
  reviews, the fast model implements. Keep plans short and hand implementation down.
- **Subagents in worktrees.** Invoke the subagents in `.agents/agents/` with the `branch`
  workspace option so each works in an isolated Git worktree, concurrently and in the
  background. The main agent only integrates and reviews.
- **Browser subagent for eyes.** Open every screen at desktop width and at 390 pixels,
  save a screenshot to `docs/screens/`, and compare it with `design/DESIGN.md` before a UI
  task is called done.
- **Plan artifact.** Put the plan in a plan artifact so the owner can comment there.
- **Structured output.** Every model call uses a response schema matching the shapes in
  the spec, and the result is validated before use. No free-text parsing.
- **Multimodal input.** Send the photo itself to Perceive. Send photo, quote and proposed
  value together to Verify.
- **Image generation for tests.** Use Gemini's image model to make the photos for generated
  visits, and say in the README that test images are generated.
- Check the Gemini skill for the current way to do each of these; do not rely on memory.

## Skills

Install these in the workspace before starting, and use each where stated. They are
third-party packages: read what an installer does before running it.

| Skill | Install | Use it for |
|---|---|---|
| graphify | `uv tool install graphifyy` then `graphify antigravity install` | Run `/graphify .` after the first scaffold and after large changes; read `graphify-out/GRAPH_REPORT.md` before cross-file edits |
| impeccable | `npx skills add pbakaus/impeccable` | Every screen: run its audit and polish commands before a UI task is called done |
| taste-skill | `npx skills add https://github.com/Leonxlnx/taste-skill --skill "design-taste-frontend"` | Layout, type and spacing decisions on every web screen |
| no-ai-slop | `npx skills add petergyang/no-ai-slop --skill no-ai-slop` | Run its detect mode on the README, docs, UI strings and the video script before each commit that touches them |
| Gemini skill | see https://github.com/google-gemini/gemini-skills | Current Gemini models and how to call them |

Where a skill's advice and `design/DESIGN.md` disagree, `design/DESIGN.md` wins.

## Design review with the Elephant-Goldfish Model (EGM)

The EGM plugin is installed in this Antigravity. Use it sparingly.

| Skill | Use this weekend |
|---|---|
| `egm-review` | Once, on `docs/PRODUCT_SPEC.md`, after wave 1 |
| `egm-resolve` | Straight after, to accept or contest each finding. The owner approves the fixes |
| `egm-drift-report` | Sunday 11:00, to find places where docs and code disagree before submitting |
| `egm-bootstrap` | After the event, to write a README per directory |
| `egm-brainstorm`, `egm-draft`, `egm-review-loop` | Skip this weekend |

## Agents and models

- The subagents in `.agents/agents/` each own one folder. Merge only after `verifier`
  passes.
- Give each agent the cheapest model that does its job well: the strongest for the
  pipeline, the mapping and the prompts; a fast one for boilerplate, tests, docs and the
  site.
- Record every choice in `config/models.json`. Runtime model names are read from that file.

## Project structure

| Path | Holds |
|---|---|
| `packages/web/` | The workspace: one dependency-free Node server (`server.ts`) and the overview, consultant list and design page (`dashboard.ts`) |
| `design/` | `tokens.css`, `components.css`, `DESIGN.md`. Every screen uses these two stylesheets and nothing else |
| `packages/pipeline/` | The five stages, the checklist engine with conditions, the mapping, corrections |
| `packages/providers/` | The one module for outside calls: cache, counts, caps; Gemini, Gradium, Tavily, Vonage, ClickHouse behind interfaces |
| `packages/cli/` | The `jagro` command line |
| `evals/` | `make_visits.py` (hand-written scenarios), `visits/`, `report.json` |
| `distil/` | The Listen fine-tune: `build_listen.py`, `listen/` job files, `RUNLOG.md` |
| `config/` | `models.json`, `rules.json`, `mapping.json`. No settings in code |
| `prompts/` | The instruction and response schema for each model stage |
| `tests/` | Unit tests for the code stages, run by Node directly |
| `fixtures/`, `scripts/accept.py` | Owner-maintained acceptance fixtures and script. Read-only for agents |
| `data/reonic/` | Reonic's files. Git-ignored |
| `scripts/` | `build.sh`, `serve.sh`, `check_copy.sh`. Each runs with no arguments |
| `site/` | The static marketing page |
| `docs/` | `RUNBOOK.md`, `LAUNCH.md`, spec, brief, account notes, `screens/`, the pitch deck |
| `.env.example` | Every key the project reads, with empty values and one comment each |

Redeploy test: on a clean machine, `docs/RUNBOOK.md` alone must be enough to build, serve
and check. The `Makefile` has `serve`, `check`, `accept`, `eval`. Add a GitHub Actions workflow that
runs `make check` on every push.

## Built to be run and maintained locally afterwards

- The temporary Google account disappears after the event. Reconcile, flag, corrections
  and the workspace must work with no cloud key, from cached stage outputs.
- Each outside service is one interface with an offline default. Swapping a provider
  touches one file.
- One file per feature, a docstring on every function. Log each model call with model,
  prompt and config, without image data. Retry 429 and 503 with backoff, twice at most.
- There are no runtime dependencies. Keep it that way unless the owner agrees: every
  package added is something to patch later.

## Design and copy

Follow `BRAND.md`, `design/DESIGN.md` and `docs/UX.md`. A new component goes into
`design/components.css`, the table in `design/DESIGN.md` and the `/design` page in the same
commit. A new chart colour is checked for colour-blind separation before it is used. Run `bash scripts/check_copy.sh` before every
commit; it fails on em dashes, en dashes, arrows, emoji, stock phrases and raw colours.

## Code and writing standards

- Small commits, one change each, imperative subject line, no secrets. Run the build before
  committing.
- Comments explain why, not what. No banner comments, no emoji, no filler docstrings.
- UI strings and docs: short plain sentences, concrete nouns, no marketing adjectives.
- No tool, model or assistant credit lines in code, comments, commit messages or docs, and
  no "generated by" footers or co-author trailers. The repository owner reviews every
  change and is its author.
- Every statement in `site/index.html` and `README.md` must be true of the code at that
  commit. Never invent a number.
- If something is unknown or untested, say so in the commit body rather than guessing.

