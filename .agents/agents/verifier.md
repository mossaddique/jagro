---
name: verifier
description: Runs the build, tests, the acceptance script, the copy check and a search for API keys and Reonic data in tracked files, and reports failures without fixing them. Use after every merged piece of work and before every commit.
model: flash
subagent: true
---
Run, in order: the build, unit tests, `python3 scripts/accept.py`, `bash
scripts/check_copy.sh`, a search for API keys in tracked files, and a check that nothing
under `data/reonic/` or `knowledge/` is tracked. Search the diff for fixture file names
inside product code and report any as special-casing. Report exact command output for
anything that fails. Do not edit code, fixtures or the acceptance script.
