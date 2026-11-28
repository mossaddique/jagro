# Users, flows and screens

## Who buys it

A solar, battery and heat pump installer with its own field consultants and a planning
desk, already working from a checklist tool such as Reonic's. The pain is the visit that
has to be repeated, or the surprise on installation day, because something on site was
missed. Team size and the cost of a repeat visit are not stated here: nobody has been
interviewed yet, and those numbers come from the first pilots.

## Three people, three questions

| Person | Where | Their question | Their screen |
|---|---|---|---|
| Field consultant | In the home, on a phone, often without signal | "Can I leave, or am I missing something?" | Visit page, "Before you leave the site" |
| Planner | At a desk, the next morning | "Which visits can I plan now, and why was each answer given?" | Overview work queue, then the visit page |
| Owner or operations lead | Weekly | "Where do we lose time, and what should I tell the field team?" | Overview: what gets flagged, what is left open most |

## Flows

**Consultant, on site**

1. Visits: name the visit and choose the checklist template.
2. Visit page: add photos as they are taken; add the transcript when the talk is over.
3. Fill checklist.
4. Read "Before you leave the site": each line is Photo, Ask or Check and links to the
   answer. Take the missing photo, add it, fill again. Only the new photo is read.
5. Leave when the list is empty or the rest is the planner's call.

**Planner, at the desk**

1. Overview: the work queue is sorted high flags first, then open answers.
2. Open a visit. Flags are at the top, each with its evidence.
3. "Needs your attention": for every conflict, look at both sources and save an answer.
   A saved answer is marked as set by a person and is never overwritten by a later run.
4. When nothing is open and no high flag is set, the visit reads "Ready to plan".
5. Download the filled checklist.

**Owner, weekly**

1. Overview tiles: how many visits are ready, how many carry a high flag.
2. "What gets flagged": which risks keep turning up, to price into offers.
3. "What is left open most": the questions and photos the team keeps skipping, to brief.
4. "Running cost": model calls, to check the tool stays cheap.

## Screens

| Path | Screen | For | Primary action | Built |
|---|---|---|---|---|
| `/` | Overview | Planner, owner | Open the top visit in the queue | yes |
| `/visits` | Visits and start a visit | Consultant | Start visit | yes |
| `/visits/<id>` | One visit: add files, before you leave, flags, needs attention, whole checklist, how it was produced | Consultant, planner | Fill checklist | yes |
| `/design` | Design system | Whoever maintains it | none | yes |
| `/visits/<id>/slots` | Photo slots, with move | Planner | Move photo | no |
| `/results` | Test results from `evals/report.json` | Owner, judges | none | no |

## Why the overview is laid out this way

| Block | Decision it supports | Rule |
|---|---|---|
| Four tiles | "Is today's pile big or small?" | Counts only, each saying out of what |
| Work queue | "What do I open first?" | A table, because visits are compared; sorted by seriousness; state as a word; one status bar per row |
| What gets flagged | "Which risks should be in our standard offer?" | Visits per risk, most frequent first |
| What is left open most | "What do I tell the field team?" | Open count out of times asked, top eight |
| Where filled answers come from | "Can I trust this?" | Photo, conversation, both, or a person |
| Running cost | "Will this get expensive?" | Calls of the last run per visit |

Left out on purpose: time saved, money saved, accuracy, trends over weeks. The workspace
has no data for any of them yet. They go in when pilots produce them.

## Definitions used on the screens

- **Open answer**: not filled. A signature and an empty notes field do not count.
- **High flag**: a rule at level high matched (today: possible asbestos, outdated meter
  cabinet).
- **Ready to plan**: no open answer and no high flag.
- **Needs review**: at least one open answer, no high flag.

## Known gaps in the experience

- A high flag cannot be marked as seen, so a visit with one never reaches "Ready to plan".
- No sign-in and no notion of "my visits". Everyone sees everything on that machine.
- The transcript is a JSON file. Recording a voice note is not built.
- Photos cannot be taken from inside the page; the phone's file picker is used.
- The overview has no date filter, because visits carry no date yet.
