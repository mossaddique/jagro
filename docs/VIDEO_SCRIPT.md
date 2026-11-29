# Video script: Jagro site visit walkthrough

Target duration: 95 to 110 seconds (maximum 120 seconds).
Format: 1920x1080 H.264 MP4 (browser captured at 1280x720 for legibility and scaled to 1920x1080), 30fps, AAC 48kHz stereo audio, burned-in captions.
Pacing: Calm, deliberate, factual. Short plain sentences. No background music.

Visual assets referenced:
- `video/title-card.png`: Opening title card (3.0 seconds).
- `video/end-card.png`: Closing end card showing `jagro.vercel.app` (3.0 seconds).

## Opening: Title card (00:00 to 00:03)

- Visual: Display `video/title-card.png` for 3.0 seconds.
- Voiceover: "A missing photo found after the visit means someone drives back. Jagro tells you what is still open before you leave."

## Scene 1: A visit goes in

- Browser flow on `https://jagro.vercel.app`:
  - Open `/` and click `New visit` to navigate to `/new`.
  - Attach the 3 grouped seed photos from `reonic-01` (`Gemini_Generated_Image_2ev91n2ev91n2ev9.jpeg`, `Gemini_Generated_Image_3pcwxa3pcwxa3pcw.jpeg`, `Gemini_Generated_Image_5cq8xi5cq8xi5cq8.jpeg`).
  - Click `Record` in Step 2 ("Add the conversation"), speak a short solar/meter site note, click `Stop`, wait through `Transcribing your recording` until speaker turns appear in `#transcript-text`.
  - Click `Fill checklist`, show plain-word progress (`Reading 3 photos`, `Reading the conversation`, `Checking every answer against its evidence`), wait for navigation to `/visits/<tempId>`, hold 2.0 seconds on the fresh filled checklist, then cut straight to `reonic-01`.
- Voiceover: "Start a new visit, add your site photos, and record the conversation straight into the checklist. These are grouped test photos, not one real house. Jagro reads each photo, reads the conversation, and checks every answer against its evidence."

## Scene 2: The checklist fills itself

- Browser flow on `https://jagro.vercel.app/visits/reonic-01?tab=checklist`:
  - Show `29 of 55 filled` across the 62-item checklist (55 answers plus 7 signatures).
  - Scroll smoothly to show a filled answer citing its photo thumbnail, a filled answer citing its quoted sentence with timestamp, and an Image item showing photos organized into checklist slots.
- Voiceover: "Here is the 62-item Reonic checklist, with 55 answers plus 7 signatures. 29 answers fill automatically. Every filled answer cites its exact photo thumbnail or its quoted sentence with timestamp. Loose site photos are sorted into their checklist slots automatically."

## Scene 3: Gaps and conflicts

- Browser flow on `https://jagro.vercel.app/visits/reonic-01`:
  - Switch to the `Still open` tab showing `Can I leave?` (`Not yet. 10 things to do before you leave.` in the house group).
  - Click `Read aloud` (`#read-aloud`) and play 2.0 seconds of the actual Gradium TTS audio fetched from `/visits/reonic-01/aloud`.
  - Scroll to the `Roof pitch` conflict showing `45 degrees` from the photos side by side with `28 degrees` from the conversation. Click a choice button so the card disappears and the open count drops from `20` to `19`.
  - Scroll to `Photos of the roof surfaces` and click `Send link to homeowner` so the one-time upload link and QR code appear.
  - Switch to the `Risks` tab to show the `High` risk card for the outdated meter cabinet with its photo and regulatory source link.
- Voiceover (Narrator): "In Still open, Read aloud speaks the gaps while the technician packs the van."
- Voiceover (Gradium TTS sample, 2.0 seconds, narrator silent): Live readout from `/visits/reonic-01/aloud`.
- Voiceover (Narrator): "When photos and the speaker disagree on roof pitch, Jagro shows both side by side. One click resolves the conflict, dropping open items from 20 to 19. For a missing photo, one click generates a one-time link and QR code for the homeowner. On the Risks tab, high risk flags like an outdated meter cabinet include the photo and regulatory source."

## Scene 4: Insights, How we know it works, and Office sign-in

- Browser flow on `https://jagro.vercel.app`:
  - Click `Insights` in the navigation bar (`/open-causes`, ~4 seconds) showing which checklist items most often stay open across visits (`X of Y visits` with `X <= Y`).
  - Click `How we test` in the navigation bar (`/results`) and show the two cohorts separately without combining scores: `40 of 40` correct answers and statuses across `6` offline code-stage visits (`0` model calls), and `57 of 57` values and `55 of 57` statuses across `12` live Gemini grouped-photo visits, highlighting the `2` cases declined to fill by design when the speaker hedged or did not confirm primary residence.
  - Scroll to the footer and click `Office sign-in` (`/login`, ~2 seconds) showing the phone number field and the single-line notice (`This demo account only delivers codes to its registered number.`), then `/verify` (~2 seconds) showing the 6-digit code field.
- Voiceover: "Insights shows which checklist items most often stay open across visits. In How we test, offline code stages score 40 of 40 answers and statuses across 6 visits with 0 model calls. Across 12 live Gemini grouped-photo visits, 57 of 57 values match, and 55 of 57 statuses match, with 2 cases declined to fill by design when the speaker hedged. Office sign-in sends a six-digit code to the consultant's phone."

## Closing: End card (last 3.0 seconds)

- Visual: Display `video/end-card.png` for 3.0 seconds.
- Voiceover: "Nothing left open. You can leave."
