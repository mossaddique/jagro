# Handoff: state on Saturday 28 November, 19:05 CET

Submission closes Sunday 29 November at 14:00 CET.

## Verified here

| What | How it was checked |
|---|---|
| Checklist engine, Reconcile, Flag, corrections, report | 11 unit tests; 33 of 33 acceptance checks through the command line |
| Model stages: request shape, reply validation, invented quotes dropped, Verify only downgrades, caches, call counts (N + 2), retry on a busy service, offline sends nothing | 9 tests against a stand-in server on this machine |
| Local mode with one tool call per line | same stand-in server; the facts match the cloud-style run |
| Overview and design system page | counts tested against the pipeline result; pages viewed at 1280 and 390 pixels; chart colours checked by script for colour-blind separation and contrast |
| Workspace | every route called with curl, including a refused cross-site request, a refused path outside the photo folder and a refused non-photo upload; pages viewed at 1280 and 390 pixels |
| Six hand-written visits | 40 of 40 values and statuses, 12 of 12 expected flags, no unexpected high flag |
| Listen fine-tune | dataset uploaded, test set generated and spot-checked; see `distil/RUNLOG.md` |

## Not verified. Treat as unproven until done

1. No stage has been run against Gemini or a real local model. The request format follows
   Google's OpenAI compatibility page; the model name in `config/models.json` is the one
   that page uses in its examples. Structured output through that endpoint, image size
   limits and HEIC handling are untested.
2. Nothing has been run on Reonic's official photos, transcripts or templates. On Reonic's
   public example checklist an earlier run of the keyword mapping left 14 choice items
   without a rule. The Map stage exists for that and has never met a real template.
3. The container files have not been built.
4. The eval visits were written by the author of the code.

## What is left, in order

| # | Task | Done when |
|---|---|---|
| 1 | Put the Gemini key in `.env`, confirm model names with the Gemini skill, fill one visit from `data/reonic/` | `stages` on the result page show real calls; the owner has read ten observation files |
| 2 | Fix what step 1 shows in `prompts/` and the validation in `stages.ts`. Downscale large photos before sending if needed (no new dependency without the owner's agreement) | the same visit fills again from cache with 0 calls |
| 3 | Run `fill --map` on every template in `data/reonic/`; read each `checklist.mapping.json` | no choice item is left unmapped without a stated reason |
| 4 | Build 12 visits from Reonic's photos or generated images, with no saved outputs, each with `expected.json`; run `make eval` with models on | `evals/report.json` from that run; README table updated from it |
| 5 | Workspace, following `docs/UX.md` and `design/DESIGN.md`: photo slot view with move, results page, mark a flag as seen, a date on each visit and a date filter on the overview; refresh `docs/screens/` | wave 2 gate in `acceptance/ACCEPTANCE.md` |
| 6 | Gradium: voice note to transcript segments, behind `packages/providers` | a recorded note becomes `transcript.json` and fills items |
| 7 | Tavily: one lookup per rule when a rule is written; store the link in `config/rules.json` | each rule's `source` is a link the owner has opened |
| 8 | Aikido scan; put the report in `docs/` | report present, findings fixed or listed |
| 9 | Finish the Distil run, download the model, run local mode per `docs/LOCAL_MODE.md` | base and tuned scores in the README; one visit filled with the network off |
| 10 | Docker build, GitHub Actions for `make check`, site on GitHub Pages, pitch deck, video script, `docs/LAUNCH.md` | final gate |

Steps 1 to 4 decide whether this wins. Do them before anything else. Steps 6 to 8 are
needed for the four partner technologies. Step 9 is the offline story; if time runs out,
say plainly in the README that it is wired and trained but not field-tested.

## Decisions already made

- No framework and no runtime dependencies. One Node process.
- Every outside call goes through `packages/providers`. Stage outputs are files in the
  visit folder and double as the cache.
- Statuses are words. Conflicts show every source. A person's correction is evidence of
  type human and is never overwritten by a later run.
- The workspace has no sign-in and listens on this machine only.
