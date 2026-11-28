# Runbook

Needs Node 22.18 or later (it runs the TypeScript files directly; there is no build step)
and Python 3 for the acceptance script and the eval visits. No packages to install.

| To do this | Run |
|---|---|
| Start the workspace | `make serve`, then open http://127.0.0.1:4173 (overview), `/visits`, `/design` |
| See it with data and no key | on the overview or the visits page, press "Load the seven made-up visits" |
| Start it with no outside call allowed | `node packages/web/src/server.ts --offline` |
| Everything that must pass before a commit | `make check` |
| Unit tests | `make test` |
| Acceptance checks on the fixture visit | `make accept` |
| Score the hand-written visits | `make eval` |
| Fill a visit from the command line | `node packages/cli/src/index.ts fill --visit <dir> --out <file>` (add `--offline` to use saved results only, `--map` to map a new template with one model call) |
| Apply a correction | `node packages/cli/src/index.ts correct --in <file> --item <id> --value '"Other"' --out <file>` |
| Build the report page | `node packages/cli/src/index.ts report --in <file> --out <file.html>` |
| Start in a container (not yet tested) | `docker compose up` |

## A visit folder

`checklist.json`, `transcript.json`, `photos/<name>.jpg`, and the saved stage outputs:
`photos/<name>.observations.json` (Perceive), `facts.json` (Listen),
`checklist.mapping.json` (Map), `filled.json` (the result, with corrections) and `.cache/`
(raw model replies by content hash). Delete a saved output to have that stage run again.
The workspace keeps its visits in `data/visits/`, which is not in git.

## Modes

| Mode | Set | Model stages call |
|---|---|---|
| cloud (default) | `GEMINI_API_KEY` in `.env` | Gemini through its OpenAI-compatible endpoint |
| local | `JAGRO_MODE=local` | a llama.cpp server at `http://127.0.0.1:8080/v1`; see `docs/LOCAL_MODE.md` |
| offline | `--offline` | nothing; saved results only |

Model names, endpoints and daily caps are in `config/models.json`. Environment variables
in `.env.example` override them.

## What costs a call

A new visit with N photos: N + 2 model calls in cloud mode, once. Opening, correcting or
viewing: none. One new photo: 2 (the photo, then the check). Each result page states the
calls of its last run. In local mode Listen makes one small call per relevant line.

## Settings

`config/mapping.json` (which fact answers which item), `config/rules.json` (risk rules),
`config/models.json` (endpoints, model names, caps), `prompts/` (instructions and response
schemas for the model stages).

## Safety notes

The workspace has no sign-in and listens on this machine only. Do not expose it on a
network without putting your own access control in front. Uploaded files stay in
`data/visits/` and are sent to the configured model endpoint when a visit is filled.
