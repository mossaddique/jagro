# The brief, in our words

Track: Site Visit Copilot, by Reonic. Submission closes Sunday 29 November 2026, 14:00 CET.
Finalist pitches at 15:30. One submission per team, one track, at least four partner
technologies.

## What to build

A copilot that takes the photos and the conversation from a home visit and fills the
installer's checklist, with evidence for every answer and flags for what is missing,
contradictory or easy to overlook.

## Checklist shape

Checklist, then Block, then Segment, then Item. Some blocks or items appear only under
conditions. Item types: Title and Description (no action), Radio (one option or empty),
Checkbox (all that apply), Freetext, Image (assign matching photos), Signature (leave
empty). Choice and image items are made of parts with ids, and conditions point at a
part of an earlier item. The exact shapes are in `docs/PRODUCT_SPEC.md`.

## Output per item

Value, status (`filled`, `missing`, `conflict`, `needs human`), evidence (the photo file or
transcript segment), and a confidence. Plus a list of flags, each with a level and text for
the planner.

## Minimum result

1. Fill the example checklist: choice fields, free text, photo slots.
2. Show evidence for every answer.
3. Flag gaps and conflicts, including outdated meter cabinets and asbestos.
4. Let the user correct a field or add a photo, and update the checklist.

## Stretch goals they list

Photo quality checks. Voice notes on site. Other sources such as emails. Asking the
homeowner for missing items by message or call. Other checklists built from the same blocks.

## How it is judged

No hidden test set; they judge what is shown.

| Criterion | What they look for |
|---|---|
| Technical depth | A pipeline with separate steps, not one giant prompt; testing on self-generated cases |
| User fit | The consultant and the planner can see sources, correct answers and trust the result |
| Business impact | Time saved, fewer second visits, fewer installation-day surprises |
| Execution and demo | Works end to end; catches the asbestos roof and the old meter cabinet |

## The 5-minute demo they want

1. A visit happens: photos and a transcript or voice note go in.
2. The checklist fills, with evidence, photos in the right slots.
3. Gaps and conflicts are flagged, the user fixes them, the checklist updates.
4. How you know it works: your test cases, edge cases and known failures.

## What to submit

A working end-to-end demo, ideally with a backup recording. Code with a README covering
setup, pipeline design and limitations. A short pitch deck: problem, solution, testing,
installer value. Plus the event's own 2-minute video.

## Their rules

Use the provided data only for this event. Any tools or models are allowed. A simple
working solution beats a complex broken one. Generating your own photos and transcripts is
encouraged. Public images only if permitted, and noted in the README.

## Domain tips from the brief

- Old meter cabinets (wooden board, screw fuses, no free space) often need replacing first.
- House connection box and main fuse: the rating matters and is often behind a cover.
- Tile type sets mounting and cost. Old corrugated fibre cement may contain asbestos:
  always flag it.
- Chimneys, skylights, dormers and dishes cut usable area and add shade.
- Existing PV, solar thermal or a wallbox change the plan.
- The outdoor heat pump unit needs space and distance from neighbours because of noise.
- No hot water tank usually means a new tank with a heat pump.
- Narrow doors or steep stairs can block delivery of the indoor unit.
- A photo usually beats a spoken guess, but photos can mislead or show only part.
