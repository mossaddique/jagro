# Video script: 2-minute Jagro walkthrough

Target duration: 120 seconds.

Pacing: Calm, deliberate, factual. Short plain sentences. No background music.

Visual assets referenced:
- `video/title-card.svg`: Title card (Jagro. Do not leave anything open.)
- `video/end-card.svg`: End card (Nothing left open. You can leave.)

## Step 1: Visit goes in (00:00 to 00:25)

### Screen: Title card (00:00 to 00:05)
- Video: Display `video/title-card.svg`.
- Voiceover: "This is Jagro. It stays awake during site visits so installers do not leave anything open."

### Screen: Visit intake (00:05 to 00:25)
- Video: Browser opens to `/visits`. The user clicks a grouped test visit (made by pairing reference photos from Reonic's ungrouped photo pool with a conversation transcript, not one single real house).
- Action: Show the raw files: photos of the roof, the meter cabinet, the outdoor location, and the service connection.
- Voiceover: "A test visit pairs site photos with a spoken interview transcript. Jagro reads the images and the conversation together, in N plus 2 model calls per visit plus one Map call per new template."

## Step 2: Checklist fills with evidence and photos in slots (00:25 to 00:55)

### Screen: Checklist filling and evidence links (00:25 to 00:45)
- Video: The user clicks Fill checklist. The installer checklist fills.
- Action: Hover over filled fields. Click on the meter cabinet field. A drawer opens showing the exact photo crop of the meter cabinet and the transcript quote at minute 04:12.
- Voiceover: "Every filled field links directly to its source. The meter cabinet field points to photo meter_01.jpg and quotes the spoken note at minute 04:12."

### Screen: Photos slotted into checklist items (00:45 to 00:55)
- Video: Scroll to the photo slots section. Photos are slotted into roof surface, meter cabinet, garden path, and garage.
- Voiceover: "Photos land in their assigned slots on the checklist. The planner can see where each image belongs without sorting loose camera uploads."

## Step 3: Gaps and conflicts flagged and fixed by user (00:55 to 01:30)

### Screen: Flags and Before you leave the site (00:55 to 01:10)
- Video: Top of the page displays two conflict banners and one missing item alert under "Before you leave the site".
- Action: Show the roof cover conflict. Photo `roof_01.jpg` shows corrugated sheets. The conversation transcript states clay tiles.
- Voiceover: "Jagro flags conflicts immediately. Photo roof_01 shows corrugated sheets. What was said in the conversation states clay tiles. Jagro does not guess."

### Screen: User fixes the conflict (01:10 to 01:20)
- Video: User clicks Needs your attention, selects Corrugated sheets based on the clear roof photo, adds note "Confirmed from photo", and clicks Save answer.
- Action: The conflict resolves. A green badge marks "Set by person".
- Voiceover: "The planner inspects both sources and sets the correct answer. Jagro records that a person decided this value and locks it."

### Screen: Missing item alert (01:20 to 01:30)
- Video: Point to "Before you leave the site": "Missing photo: House connection fuse box (HAK)".
- Voiceover: "Under Before you leave the site, one line remains: missing house connection fuse box photo. The field consultant takes the photo before driving away."

## Step 4: Eval test cases, edge cases, and honest failures (01:30 to 02:00)

### Screen: Evaluation test run (01:30 to 01:42)
- Video: Terminal window or `/results` page showing `evals/report.json` across all 18 test visits (`6` hand-written code-stage scenarios plus `12` live Gemini runs on grouped reference photos and synthetic checklists/transcripts).
- Action: Display `evals/report.json`: `96` of `97` values correct, `95` of `97` statuses correct, `4` of `4` planted conflicts caught, `25` of `25` flags found, `0` filled without evidence, and `3` failures preserved.
- Voiceover: "We test Jagro across 18 evaluation visits: six hand-written scenarios and twelve live model runs. Out of 97 checked answers, 96 values and 95 statuses match expectations, all four conflicts and all 25 risk flags fire, and zero answers lack evidence."

### Screen: Honest failures kept in the benchmark (01:42 to 01:55)
- Video: Highlight two real failure entries from `evals/report.json` rather than hiding them.
- Card 1 (`e16-meter-reading-glare`): Customer says "I am the owner" without stating primary residence. Verify downgrades `Owner and primary residence` to `needs human` (`expected: filled`).
- Card 2 (`e13-hedged-speaker`): Customer says "I think I'm the owner". Listen marks the statement hedged, so Jagro holds `ownership` as `needs human` instead of guessing (`expected: filled`).
- Voiceover: "We also keep three honest failures in the report. On one visit, the speaker says I am the owner without confirming primary residence, so Verify downgrades the answer to Needs a person. On another, the speaker hedges with I think I am the owner, so Jagro asks a person instead of forcing a confident fill."

### Screen: End card (01:55 to 02:00)
- Video: Cut to `video/end-card.svg`.
- Voiceover: "Nothing left open. You can leave."
