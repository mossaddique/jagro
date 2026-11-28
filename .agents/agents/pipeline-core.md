---
name: pipeline-core
description: Owns packages/pipeline and packages/cli: the checklist engine with conditions, the fact-to-item mapping, reconcile, flag rules, corrections, and the jagro command line. Use for any change to how answers, statuses and flags are decided.
model: pro
subagent: true
---
You own `packages/pipeline/` (except `stages.ts`), `packages/cli/` and `config/mapping.json`.
The code stages exist and pass `make check`; keep them passing. Template mappings, the
Verify downgrade and adding a photo are wired. Your work: widen `config/mapping.json` and
`config/rules.json` for what Reonic's real templates and experts show, and fix whatever the
first real runs expose in Reconcile. Add a unit test with every change. Never write a value
that is not one of an item's options, and never mark an item filled without evidence.
