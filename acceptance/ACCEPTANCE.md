# Acceptance gates

A wave is finished when its gate passes, not when its code is written.

## Wave 1 gate

| Check | How |
|---|---|
| Nothing regressed | `make check` exits 0 (it does at handoff) |
| Real photos are read | Perceive writes an observations file for every photo in `data/reonic/`, and the owner agrees with ten of them |
| A real transcript is read | Listen writes `facts.json`; every quote is found in the segment it cites |
| Evidence is visible | the checklist screen shows the photo or the quoted sentence beside every answer |
| Conflicts are not hidden | roof tile type and meter cabinet show both sources and the word "Conflict" |
| Nothing invented | scaffolding and the house connection photo show "Missing" |

## Wave 2 gate

| Check | How |
|---|---|
| Real inputs | photos and a transcript from Reonic's data produce a filled checklist the owner agrees with |
| Reonic's templates | every example checklist in `data/reonic/` loads, its conditions evaluate, and it fills without an error |
| Verify stage | an answer whose evidence does not support it is downgraded to "Needs a person" |
| Corrections | correcting a field and adding a photo update the checklist without re-perceiving other photos |
| Evals | `evals/report.json` from a run with the model stages on, over at least 12 visits that have no saved outputs; the README table matches it |
| Call budget | a new visit with N photos reports at most N + 2 model calls; reopening it reports 0 |

## Final gate, Sunday 12:00

| Check | How |
|---|---|
| All acceptance checks pass | `python3 scripts/accept.py` exits 0 |
| The two named risks | the demo visit shows the asbestos flag and the old meter cabinet flag at level high |
| One-command start | `make serve` on a clean clone serves the product; `docker compose up` does the same |
| Without internet | one visit filled with the network off in local mode, or the README says plainly that this was not done |
| No cloud key | with an empty `.env`, the fixture visit still fills and the workspace still opens |
| Viewed, not assumed | a screenshot of each screen at desktop and 390 pixels is in `docs/screens/` |
| Four partners working | Gemini, Gradium and Tavily in the product; the Aikido report in `docs/` |
| Submission pieces | README with setup, pipeline design and limitations; pitch deck; 2-minute video; backup recording |
| Copy and secrets | `bash scripts/check_copy.sh` passes; no key and no Reonic data in git or its history |
| Claims | every sentence on the site and in the README is true of this commit |

## What the owner checks by hand

1. Read three generated visits. Are the expected answers actually right?
2. Feed it a visit you assembled yourself from Reonic's photos. Do the conflicts it reports
   match what you see?
3. Hand the workspace to someone who has not seen it. Can they find why an answer was
   given within ten seconds?
4. Show a Reonic expert the flags. Which are wrong, and which are missing?
