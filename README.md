# Jagro: a site visit copilot that shows its evidence

Built at Big Berlin Hack, 28-29 November 2026. Track: **Site Visit Copilot** (Reonic).

An installer visits a home to plan solar, a battery or a heat pump, takes photos, talks to
the owner, and then fills a long checklist by hand. Things slip: an old meter cabinet, a
roof that may contain asbestos, a photo nobody took. They come back as a second visit or a
surprise on installation day.

Jagro takes the photos and the conversation, fills the checklist, shows the evidence for
every answer, and flags what is missing, contradictory or easy to overlook. The name comes
from "jago", "stay awake" in Bengali and Hindi.

> Status: hackathon build in progress. The table at the end says what works. All data is
> fictional.

## How it works

Five stages, each with its own output, so every answer can be traced and each stage tested
alone.

| Stage | In | Out |
|---|---|---|
| 1. Perceive | Unsorted photos | One observations file per photo: category, facts with confidence, quality |
| 2. Listen | Transcript or voice note | Facts, each tied to the sentence it came from |
| 3. Reconcile | Observations, facts, the checklist | A value and a status per item: filled, missing, conflict, needs human |
| 4. Verify | Each filled answer with its evidence | Answers the evidence does not support are downgraded, never kept |
| 5. Flag | The reconciled visit, the risk rules | Flags for the planner, each with a level, a reason and evidence |

Stages 3 and 5 are plain code. Stages 1, 2 and 4 use a model, and their outputs are cached
on disk, so a visit is perceived once and can be reconciled again at no cost. A sixth, one-off
step maps a new checklist template to the facts the pipeline knows, once per template.

When a photo and the owner disagree, Jagro does not pick silently. It marks a conflict,
proposes the photo-based value, and shows both sources.

## How we know it works

Three kinds of check, kept apart because they prove different things.

| Check | What it proves | Result today |
|---|---|---|
| `make accept`: 33 acceptance checks on one made-up visit, through the command line | Statuses, evidence, conflicts, hidden blocks, corrections, zero outside calls | 33 of 33 pass |
| `make eval`: 6 hand-written visits in `evals/visits/`, each a scenario with expected answers | The code stages (reconcile, flag, conditions) on saved stage outputs | 40 of 40 values, 40 of 40 statuses, 12 of 12 expected flags, 0 unexpected high flags, 0 answers without evidence |
| `make test`: 20 unit tests, 9 of them against a stand-in model server | Request shape, reply validation, caching, call counts, retries, both Listen styles | 20 of 20 pass |
| A real model on real photos | Whether the photo reading is any good | not run yet. No accuracy number is claimed |

The eval visits were written by the same person who wrote the code, so they show the code
does what was intended, not that the intent is right. A planner should read them.

## Partner technologies

| Partner | Use | Needed for submission |
|---|---|---|
| **Google DeepMind** | Gemini reads the photos, extracts facts from the transcript, verifies answers against evidence, and generates test visits. Built in Antigravity | yes |
| **Gradium** | Voice notes on site in; the summary of open items read back | yes |
| **Tavily** | Finds the published guidance behind a risk rule, so a flag links to its source | yes |
| **Aikido** | Security scan of this repository; the tool handles customer photos | yes |
| **Vonage** | Texts the homeowner for a missing photo; the reply lands in the right slot | stretch 1 |
| **ClickHouse** | Stores visits, evidence and test results for the results view | stretch 2 |

## Run it

Node 22.18 or later. No install step and no dependencies. See [docs/RUNBOOK.md](docs/RUNBOOK.md).

```
make serve      # the workspace at http://127.0.0.1:4173
make check      # copy check, unit tests, acceptance checks
make eval       # score the hand-written visits and write evals/report.json
make fixture    # fill the made-up visit and write out/v01.report.html
```

With an empty `.env` the workspace opens, the made-up visits load from saved results, the
overview counts them, and corrections work. Reading new photos needs a model: Gemini with `GEMINI_API_KEY`, or a
model on this machine with `JAGRO_MODE=local`.

## Without internet

Many homes have no signal in the cellar where the meter cabinet is. The model stages speak
to any OpenAI-compatible endpoint, so the same pipeline runs against a llama.cpp server on
the laptop. The plan in [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md) uses Qwen3.5, which is
published under Apache 2.0 and reads images at every size. A small Listen model is being
trained on Distil Labs from `distil/listen/`. Local mode is wired and tested against a
stand-in server; it has not yet been run against a real local model.

## Limitations

- A photo can mislead. Low-confidence readings are marked "needs human", not filled.
- The risk rules are a starting set from the track brief and on-site experts. They are not
  a substitute for an electrician or an asbestos survey.
- Reonic's data is used only for this event and is not in this repository.

## What works today

| Piece | State |
|---|---|
| Checklist engine for Reonic's format, with show and hide conditions | works, tested |
| Reconcile: values, the four statuses, conflicts with both sources, photo slots | works, tested |
| Flag: eleven risk rules as data | works, tested |
| Corrections that keep flags and re-evaluate conditions | works, tested |
| Workspace: start a visit, add photos and a transcript, fill, evidence beside every answer, corrections, a list of what to capture before leaving the site | works; every route exercised; screenshots at 1280 and 390 pixels in `docs/screens/` |
| Overview for the planner and the owner: work queue, what gets flagged, what is left open most, answer sources, model calls | works, counted from saved results, tested |
| Design system: tokens, component styles, rules, and a living page at `/design` | works |
| Command line, call counter, disk cache, daily caps, retries | works, tested |
| Perceive, Listen, Verify and Map adapters, cloud and local mode | written and tested against a stand-in server; not yet run against Gemini or a local model |
| Mapping any installer's template to facts | keyword rules work; the model-assisted Map stage is written and not yet run on a real template |
| Small local Listen model | dataset written; test set generated on Distil Labs; training not started |
| Generated test visits with images, voice, rule source links, messaging | not built |
| Container start | files written, not tested |
| Results on real photos | none yet; no numbers are quoted until a real run |

## Docs

- [docs/BRIEF.md](docs/BRIEF.md): what the track asks for and how it is judged
- [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md): pipeline, data shapes, rules, build waves
- [acceptance/ACCEPTANCE.md](acceptance/ACCEPTANCE.md): the gates
- [docs/UX.md](docs/UX.md): who uses it, their flows, every screen and why
- [design/DESIGN.md](design/DESIGN.md): the design system; live at `/design` in the workspace
- [docs/HANDOFF.md](docs/HANDOFF.md): exact state and what is left, in order
- [docs/LOCAL_MODE.md](docs/LOCAL_MODE.md): running without internet
- [AGENTS.md](AGENTS.md): instructions for coding agents
