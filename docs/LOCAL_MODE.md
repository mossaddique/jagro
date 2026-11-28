# Running without internet

Status: wired and tested against a stand-in server. Not yet run against a real local model.

## How it fits

`packages/providers` sends every model request as an OpenAI-style chat completion. Cloud
mode points at Gemini. Local mode points at a llama.cpp server on the same machine. Nothing
else in the pipeline changes, and saved results are the same files either way.

| Stage | Cloud | Local |
|---|---|---|
| Perceive (photo) | Gemini, one call per photo | Qwen3.5 with vision, one call per photo |
| Listen (transcript) | Gemini, one call for the relevant lines | the small tuned model, one short tool call per relevant line (`listenStyle: pairs`) |
| Verify | Gemini, one call | Qwen3.5 with vision, one call |
| Map a template | Gemini, once per template | do this once while online and keep `checklist.mapping.json` |

## Model choice and licence

Qwen3.5 is published under Apache 2.0, which allows commercial use, and every size reads
images. Start with the 4B model for Perceive and Verify on a laptop and the tuned 2B model
for Listen. Confirm the licence line on each model card before shipping; licences are per
model, not per family.

## Steps

1. Install llama.cpp and download a Qwen3.5 GGUF with its vision projector file from the
   model's Hugging Face page.
2. Start the server with tool calling on, for example
   `llama-server -m <model.gguf> --mmproj <projector.gguf> --jinja --port 8080`.
   Check the flags against the llama.cpp version you install.
3. Put the name the server reports into `config/models.json` under `endpoints.local.models`.
4. `JAGRO_MODE=local make serve`.
5. Run `make eval` style checks on visits with real photos before trusting it. A small
   model will read photos worse than Gemini. The design absorbs that in two ways: low
   confidence becomes "Needs a person", and a visit filled offline can be checked again
   by Gemini when the laptop is back online (the second-opinion step, not built yet).

## The small Listen model

`distil/build_listen.py` writes the task, the tool definitions, eight seed examples and the
generation settings to `distil/listen/`. The pipeline reads the task text and tools from
the same files, so training and use cannot drift apart. State of the run is in
`distil/RUNLOG.md`.

## Not built

- The second-opinion step when signal returns.
- Fine-tuning Perceive. Distil Labs cannot generate synthetic images, so that needs real
  labelled photos, which only exist after pilots.
- Running on a phone. The same GGUF files run in on-device runtimes, but nothing here has
  been tried on one.
