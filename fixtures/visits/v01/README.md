# Fixture visit v01

A made-up site visit written for acceptance testing. It contains no Reonic data.

- `checklist.json` follows the shape of Reonic's checklist types: blocks, segments, items,
  parts with ids, and `conditionalAction` (the heat pump block shows only when the "Heat
  pump" part of the interests item is checked).
- `transcript.json` follows the shape of Reonic's transcripts: `meetingName` and
  `segments` with `timeSeconds`, `speaker` and `text`, small talk included.
- `facts.json` is the Listen stage's output for this transcript, and its cache.
- `photos/` holds no images. It holds one `<name>.observations.json` per photo, the exact
  output shape of the perception stage. With `--offline` the pipeline reads these instead
  of calling a vision model, so reconciliation, flags and verification are tested with no
  outside call. In normal use the perception stage writes the same files next to each real
  photo and they act as its cache.
