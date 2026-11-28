# Evals

`make_visits.py` writes six hand-written scenarios to `visits/`. Each has the saved stage
outputs a model would produce and an `expected.json` with the answers a careful planner
would expect. `make eval` scores the code stages against them and writes `report.json`.

These visits do not test a model. The next step is visits with real or generated photos
and no saved outputs, scored the same way with the model stages on.
