# Evals

`make_visits.py` writes six hand-written scenarios to `visits/`. Each has the saved stage
outputs a model would produce and an `expected.json` with the answers a careful planner
would expect. `make eval` scores the code stages against them and writes `report.json`.

These visits (`e01`..`e06`) do not test a model.

Visits `e07`..`e18` pair grouped generated images and photos from Reonic's ungrouped reference pool with synthetic transcripts (not real houses) and use synthetic checklists. These are used to run a full live evaluation of the pipeline stages including models. All images copied from the Reonic reference pool with the prefix `Gemini_Generated_Image_` are AI-generated images.
