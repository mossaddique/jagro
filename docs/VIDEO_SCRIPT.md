# Video script: 2-minute Jagro walkthrough

Target duration: 120 seconds.

Pacing: Calm, deliberate, factual. Short plain sentences. No background music.

Visual assets referenced:
- `video/title-card.svg`: Title card (Jagro. Do not leave anything open.)
- `video/end-card.svg`: End card (Nothing left open. You can leave.)

## Part 1: The missed photo problem (00:00 to 00:20)

### Screen: Title card (00:00 to 00:05)
- Video: Display `video/title-card.svg`.
- Voiceover: "This is Jagro. It stays awake during site visits so solar and heat pump installers do not leave anything open."

### Screen: The missed photo problem (00:05 to 00:20)
- Video: An installer van parked outside a residential house. Cut to a paper clipboard and a smartphone gallery with 50 unsorted utility photos.
- Voiceover: "A technician visits a home, takes photos of the roof, the meter cabinet, and the heating room, and discusses technical options with the homeowner. Back at the office, the planner discovers the house connection box photo was never taken, or an outdated meter cabinet was missed. The result is an expensive second visit."

## Part 2: reonic-01 report and grouped evidence (00:20 to 00:45)

### Screen: reonic-01 visit intake and checklist fill (00:20 to 00:35)
- Video: Open browser to `/visits`. Open the `reonic-01` visit bundle.
- Note on screen: "Test visit pairing ungrouped Reonic reference photos with a consultation transcript (not one single real house)."
- Action: Show the raw inputs: roof photos, meter cabinet photos, and the conversation transcript. The user clicks Fill checklist. The 62-item checklist populates.
- Voiceover: "Here is the reonic-01 test bundle, pairing reference photos with a consultation transcript. Jagro processes the visit in N plus 2 model calls. Every answer fills with verifiable evidence."

### Screen: Verifiable evidence and photo slots (00:35 to 00:45)
- Video: Click on the meter cabinet row. A drawer displays the cropped photo showing the existing meter setup alongside the spoken quote at minute 01:19. Scroll down to show photo slots organizing loose camera uploads into roof, electrical, and heating slots.
- Voiceover: "Every filled field cites its source. Clicking an item opens the exact photo crop or the verbatim spoken quote with its timestamp. Photos are automatically organized into checklist slots."

## Part 3: Before you leave the site and Gradium voice replay (00:45 to 01:00)

### Screen: Before you leave the site panel (00:45 to 00:52)
- Video: Focus on the yellow band at the top of the visit page: "Not yet. 5 things are still open." The to-do list orders items by seriousness: high safety flags first, then missing photos, then unconfirmed answers.
- Action: Mouse hovers over the missing house connection box photo item.
- Voiceover: "Before the technician drives away, the Before you leave the site panel prioritizes what is open. High safety risks appear first, followed by missing mandatory photos."

### Screen: Gradium audio readout (00:52 to 01:00)
- Video: The user taps the speaker button on the Before you leave panel. Audio plays directly from `/visits/:id/aloud`.
- Voiceover (Gradium audio sample): "Attention: Take photo of house connection box and main fuse. Check meter cabinet replacement: sources disagree."
- Voiceover (Narrator): "Gradium reads open items aloud over text-to-speech, so the technician can hear what is missing while packing the van."

## Part 4: Interactive conflict resolution and Loop 3 learning (01:00 to 01:25)

### Screen: Side-by-side conflict resolution (01:00 to 01:15)
- Video: Click on Needs your attention. Display the roof tile conflict. Photo roof_01.jpg shows corrugated fibre cement sheets. The spoken transcript at minute 01:04 says clay tiles.
- Action: The user reviews both sources, selects Corrugated sheets based on the clear photograph, types "Confirmed from photo", and clicks Save answer.
- Voiceover: "When a photo and a homeowner disagree, Jagro flags an explicit conflict and proposes the photo. It never guesses silently. The planner reviews both sources and confirms the value. Jagro locks the field as Decided by a person."

### Screen: Loop 3 open causes ledger (01:15 to 01:25)
- Video: Navigate to `/open-causes`. Show the ClickHouse event log (`jagro_item_events`) recording the override, the chosen root cause (homeowner misstatement), and the timestamp.
- Voiceover: "This completes Loop 3: company learning. Every override writes to our ClickHouse ledger at /open-causes, identifying why discrepancies happen and refining rules across the entire installation business."

## Part 5: Honest split evaluations and weaknesses (01:25 to 01:45)

### Screen: Evaluation breakdown across cohorts (01:25 to 01:38)
- Video: Navigate to `/results`. Display the evaluation report broken down strictly by cohort.
- Cohort card 1: 6 offline code-stage visits: 40 of 40 items correct with 0 model calls.
- Cohort card 2: 12 live Gemini visits: 57 of 57 values match after e15 answer-key fix; 55 of 57 statuses match, with e13 and e16 declined to fill by design. 4 of 4 planted conflicts found. 25 of 25 flags raised. 0 items filled without evidence.
- Cohort card 3: reonic-01 62-item Reonic checklist test bundle: 29 filled, 20 open, 6 needs a person, 4 flags.
- Voiceover: "We evaluate Jagro across three strict cohorts rather than a blended ratio. On 12 live Gemini visits, 57 of 57 values match expectations, and 55 of 57 statuses match, with two items kept as needs a person because the speaker hedged. On the 62-item Reonic checklist, 29 items fill with verified evidence, 20 remain open for on-site checks, and 4 safety flags fire."

### Screen: Documented weaknesses kept visible (01:38 to 01:45)
- Video: Scroll to the documented gaps section:
  1. Meter cabinet number remained missing despite extracted meters and merge.
  2. Hot water note was routed elsewhere in the free-text fields.
  3. Solar thermal negative was not inferred from silence.
- Voiceover: "We keep weaknesses visible: the meter cabinet number stayed missing despite extracted meters, hot water notes routed to a general note field, and solar thermal absence was not inferred from silence."

## Part 6: Partner stack and closing (01:45 to 02:00)

### Screen: Six-partner stack (01:45 to 01:55)
- Video: Display the partner integration overview: Google DeepMind Gemini for vision and verification, Gradium for on-site voice replay, Tavily for German regulatory standards (TRGS 519 and DIN VDE), ClickHouse for event analytics, Vonage for two-factor authentication, and Aikido for security auditing.
- Voiceover: "Jagro is powered by six partner technologies: Gemini for multimodal extraction and verification, Gradium for voice replay, Tavily for regulatory norms, ClickHouse for operational learning, Vonage for sign-in security, and Aikido for code auditing."

### Screen: End card (01:55 to 02:00)
- Video: Cut to `video/end-card.svg` showing live links (`https://jagro.vercel.app`, Beam Reonic disk demo `https://c2021091-df36-4c9e-8515-3a8b122354cc-4173.app.beam.cloud`, and site `https://8085c1c0-b819-40c4-bc56-336e77ea560a-4173.app.beam.cloud`).
- Voiceover: "Nothing left open. You can leave."
