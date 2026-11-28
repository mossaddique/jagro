# Strings: old beside new

Every button, empty state, notice and flag text visible in the four screenshots, plus the
error messages behind them. "Same" means keep it exactly. The Where column names the file
and function; search for the old string.

`server` is `packages/web/src/server.ts`. `dashboard` is `packages/web/src/dashboard.ts`.
`rules` is `config/rules.json`.

## Every page

| Where | Old | New |
|---|---|---|
| server, `page` | Jagro (text in `a.brand`) | The inline wordmark SVG from IMPLEMENT.md, with `aria-label="Jagro"` |
| server, `page` | Overview, Visits, Design system | Same |
| server, `page` | Jagro flags what should be looked at. A qualified person decides. | Same |
| server, `modeLine` | Model stages run in {mode} mode at {host}. | Awake. Reading new photos in {mode} mode at {host}. |
| server, `modeLine` | Model stages are off. {reason} Saved results still open. | Models are switched off. {reason} Saved results still open. |
| server, `modeLine` | Started with --offline: only saved results are used and nothing leaves this machine. | Offline. Only saved results are used and nothing leaves this machine. |

## Overview

| Where | Old | New |
|---|---|---|
| dashboard, `dashboardHtml` | Overview (the h1) | With a high flag: "{high} of {filled visits} visits carry a high flag. Open those first." One high flag: "1 of {n} visits carries a high flag. Open that one first." No high flag, answers open: "{open} of {total} answers are still open." Nothing open: "Nothing left open. Every visit is ready to plan." |
| dashboard, `dashboardHtml` | (new, primary action) | Open {name of the first visit in the queue} |
| dashboard, `dashboardHtml` | (new, beside the loop) | {filled} of {total} answers filled |
| dashboard, `dashboardHtml` | (new, under it) | {open} are still open. No visit is ready to plan yet. When some are ready: {open} are still open. {ready} of {n} visits are ready to plan. |
| dashboard, `dashboardHtml` | Every figure is counted from the visits in this workspace. | Same, at the end of the mode note |
| dashboard, tiles | Visits filled / {n} not filled yet | Visits filled / of {n} in this workspace |
| dashboard, tiles | Ready to plan / Every answer filled, no high flag | Ready to plan / of {n}. Nothing open, no high flag |
| dashboard, tiles | With a high flag / Look at these before an offer goes out | With a high flag / of {n}. Look before an offer goes out |
| dashboard, tiles | Open answers / Out of {total} across all visits | Open answers / of {total} across all visits |
| dashboard | Work queue | Same |
| dashboard | Most serious first. A visit is ready to plan when nothing is open and no high flag is set. | Same |
| dashboard, `SEGMENTS` legend | Filled, Need a person, In conflict, Missing | Filled, Needs a person, Conflict, Missing |
| dashboard, table head | Visit, State, High flags, Open answers, Answers by status | Same |
| dashboard, queue row | {open} (a bare number) | {open} of {answers in that visit} |
| dashboard, states | High flag, Needs review, Ready to plan, Not filled | Same |
| dashboard, `stack` | No result yet | Same |
| dashboard | What gets flagged | Same |
| dashboard | Visits in which each risk was flagged. Price these into offers before the second visit finds them. | Same |
| dashboard | No flags yet. | Same |
| dashboard | What is left open most | Same |
| dashboard | Questions and photos that most often come back unanswered. Brief the field team on the top three. | Same |
| dashboard | Nothing is open. | Nothing left open. |
| dashboard | Where filled answers come from | Same |
| dashboard | {n} filled answers. Each one cites its source on the visit page. | Same |
| dashboard | A photo, The conversation, Both, A person's correction | Same |
| dashboard | Running cost | Same |
| dashboard | Model calls made by the last run of each visit. Opening, correcting and this page cost none. | Same |
| dashboard | Model calls, Results read from disk | Same |
| dashboard, empty | No visits yet. Start one, or load the made-up visits to see how the overview reads. | Heading: No visits yet. Text: Start one, or load the seven made-up visits to see a full queue. |
| dashboard, empty | Start a visit (button) | Same, now the primary button |
| dashboard, empty | Load the seven made-up visits (button) | Same |

## Visits

| Where | Old | New |
|---|---|---|
| server, `visitsPage` | Visits | Same |
| server, `visitsPage` | Visit, State (table head) | Same |
| server, `visitsPage` | Not filled yet | Same |
| server, `visitsPage` | {a} filled, {b} open, {c} flags | Same |
| server, `visitsPage` | No visits yet. Start one below, or open the example. | No visits yet. Start one below, or load the seven made-up visits. |
| server, `visitsPage` | Start a visit | Same |
| server, `visitsPage` | Visit name | Same |
| server, `visitsPage` | Checklist template (JSON) | Same |
| server, `visitsPage` | Start visit (button) | Same |
| server, `visitsPage` | Load the seven made-up visits (button) | Same |
| server, `visitsPage` | Fictional homes with saved results. No model call. | Same |

## One visit

| Where | Old | New |
|---|---|---|
| server, `visitPage` | All visits | Same |
| server, `visitPage` | Add photos | Same |
| server, `visitPage` | Add the transcript (JSON) / Replace the transcript (JSON) | Same |
| server, `visitPage` | Fill checklist (button) | Same |
| server, `visitPage` | {n} photo files, {m} photos read earlier, transcript added / no transcript. | Same |
| server, `visitPage` script | Saving {file name} | Same |
| server, `visitPage` | Not filled yet. Add what you have, then fill the checklist. | Nothing filled yet. Add your photos and the transcript, then fill the checklist. |
| server, `visitPage` | {a} filled, {b} in conflict, {c} need a person, {d} missing. | {a} filled, {b} conflict, {c} need a person, {d} missing. |
| dashboard, `beforeYouLeave` | Before you leave the site (the h2) | Several open: "Not yet. {n} things are still open." One open: "Not yet. 1 thing is still open." None: "Nothing left open. You can leave." |
| dashboard, `beforeYouLeave` | {n} things to capture while you are still here. Each one links to its answer below. | {filled} of {total} answers are filled. Get these while you are still in the house. Each one links to its answer below. |
| dashboard, `beforeYouLeave` | Nothing is open. This visit is complete. | Every answer is filled. The planner takes it from here. |
| dashboard, `beforeYouLeave` | Photo, Ask, Check (chips) | Same |
| dashboard, `beforeYouLeave` | Take {item} | Same |
| dashboard, `beforeYouLeave` | {item}: the sources disagree | Same |
| dashboard, `beforeYouLeave` | {item}: the reading is unsure | {item}: Jagro is not sure. Check it yourself |
| server, `visitPage` | Flags for the planner | Same |
| server, `visitPage` | High, Medium, Low | Same |
| server, `visitPage` | Rule source: {source} | Same |
| server, `visitPage` | No flags. | Same |
| server, `visitPage` | Needs your attention | Same |
| server, `visitPage` | Nothing is open. | Nothing left open. |
| server, `visitPage` | The whole checklist | Same |
| server, `visitPage` | Item, Answer, Status, Evidence (table head) | Same |
| server, `STATUS` | Filled, Conflict, Needs a person, Missing | Same |
| server, `visitPage` | No answer / No evidence | Same |
| server, `fixForm` | Choose an answer | Same |
| server, `fixForm` | Save answer (button) | Same |
| server, `evidenceHtml` | Photo {file} (read earlier, file not kept here) | Photo {file}. Read earlier, file not kept here. |
| server, `evidenceHtml` | Said at {m:ss}: "{quote}" | Same |
| server, `evidenceHtml` | Set by a person | Same |
| server, `visitPage` | How this was produced | Same |
| server, `visitPage` | Outside calls in the last run: {n} model, {m} search. | Same |
| server, `visitPage` | Download the filled checklist (JSON) | Same |

## Notices and errors

These are already plain and complete. Keep them.

| Where | Old | New |
|---|---|---|
| server, `readBody` | That file is larger than 15 MB. Nothing was saved. | Same |
| server, `handle` | That request came from another site and was refused. | Same |
| server, `handle` | Give the visit a name with letters or numbers. | Same |
| server, `handle` | A visit named {id} already exists. Nothing was changed. | Same |
| server, `handle` | That file is not valid JSON. Nothing was saved. | Same |
| server, `handle` | That file has no blocks, so it is not a checklist template. Nothing was saved. | Same |
| server, `handle` | {name} is not a photo this tool reads (jpg, png, webp, heic). Nothing was saved. | Same |
| server, `handle` | That transcript is not valid JSON. Nothing was saved. | Same |
| server, `handle` | That transcript has no segments list. Nothing was saved. | Same |
| server, `handle` | {error} Your files are saved. Nothing else changed. | Same |
| server, `handle` | That item is not in this checklist. Nothing was changed. | Same |
| server, `handle` | Page not found | Nothing at this address. |
| server, `handle` | No visit named {id} | No visit named {id}. It may have been renamed. |
| server, `handle` | No such photo. / That action is not available here. | Same |

## Flag texts

A flag is never a joke. Nine of the eleven are kept word for word. Two are tightened.

| Rule in `rules` | Level | Old | New |
|---|---|---|---|
| asbestos-roof | High | The roof looks like corrugated fibre cement, which may contain asbestos. Have it assessed before any roof work is planned. | Same |
| old-meter-cabinet | High | The meter cabinet looks outdated. It may have to be replaced before solar or a heat pump can be connected. | Same |
| listed-building | Medium | The building is listed. Roof and facade work usually needs a permit from the heritage authority before planning goes further. | Same |
| not-the-owner | Medium | The customer is not the owner. The owner's written consent is needed before an offer. | Same |
| main-fuse-unknown | Medium | No usable photo of the house connection box and main fuse. The fuse rating is needed for a heat pump or wallbox. | Same |
| new-tank-needed | Medium | There is no hot water tank. A heat pump usually needs a new tank. | Same |
| neighbour-distance | Medium | The outdoor unit would be less than 5 m from a neighbour. Check noise limits for this location. | Same |
| statement-contradicted | Medium | What the owner said and what the photos show disagree on "{title}". See the item for both sources. | The owner and the photos disagree on "{title}". Both sources are on the item. |
| roof-obstacles | Low | Obstacles on the roof reduce usable area and add shade: {values}. | Same |
| existing-systems | Low | An existing system is present and changes the plan: {values}. | Same |
| photo-quality | Low | These photos are blurred or unusable and were not used as evidence: {files}. | Blurred or unusable, so not used as evidence: {files}. Retake them if you are still on site. |

The two flag changes touch `config/rules.json` and may be asserted in `tests/` and in
`fixtures/*/expected.json`. If a test compares the text, either update the expected text
or skip these two rows. Saved `filled.json` files keep the old text until the visit is
filled again.

## New strings for the six drawn states

| State | Heading | Text | Action |
|---|---|---|---|
| No visits yet | No visits yet. | Start one, or load the seven made-up visits to see a full queue. | Start a visit |
| Nothing left open | Nothing left open. You can leave. | Every answer is filled. The planner takes it from here. | none |
| Blurred photo | That photo came out blurred. | It was not used as evidence. Take it again while you are still on site. | none |
| Conflict | The photo and the owner disagree. | Look at both sources, then save the answer you trust. | none |
| Models switched off | Models are switched off. | New photos cannot be read until a key is set. Saved results still open. | none |
| Page not found | Nothing at this address. | The visit may have been renamed. | All visits |
