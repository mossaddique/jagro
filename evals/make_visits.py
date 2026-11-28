#!/usr/bin/env python3
"""Writes the made-up test visits under evals/visits/.

Each visit is a scenario written by hand: what was said, what each photo shows, and what a
careful planner would expect on the checklist. The photo observations and transcript facts
are written here as the model stages would save them, so these visits test the code stages
(reconcile, flag, conditions, evidence) with no model call. They say nothing about how well
a model reads a real photo. Run: python3 evals/make_visits.py
"""
import json, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "evals" / "visits"
CHECKLIST = json.loads((ROOT / "fixtures" / "visits" / "v01" / "checklist.json").read_text())

def photo(category, obs, usable=True):
    return {"category": category, "observations": [{"fact": k, "value": v, "confidence": c} for k, v, c in obs], "quality": {"blur": not usable, "usable": usable}}

def visit(name, about, lines, facts, photos, items, flags):
    d = OUT / name
    if d.exists(): shutil.rmtree(d)
    (d / "photos").mkdir(parents=True)
    c = dict(CHECKLIST, name=f"Test visit {name}")
    (d / "checklist.json").write_text(json.dumps(c, indent=2))
    if lines is not None:
        segs = [{"timeSeconds": round(4 + i * 7.5, 2), "speaker": s, "text": t} for i, (s, t) in enumerate(lines)]
        for f in facts:
            assert f["quote"].lower() in segs[f["segment"]]["text"].lower(), (name, f["quote"])
        (d / "transcript.json").write_text(json.dumps({"meetingName": name, "segments": segs}, indent=2))
        (d / "facts.json").write_text(json.dumps({"facts": facts}, indent=2))
    for file, obs in photos.items():
        (d / "photos" / f"{file}.observations.json").write_text(json.dumps(obs, indent=2))
    (d / "expected.json").write_text(json.dumps({"about": about, "items": items, "flags": flags}, indent=2))

def fact(key, value, segment, quote, confidence=0.9, hedged=False):
    return {"key": key, "value": value, "segment": segment, "quote": quote, "confidence": confidence, "hedged": hedged}

A, B = "Speaker 1", "Speaker 2"
ok = lambda v: {"value": v, "status": "filled"}

visit("e01-modern-home", "A recent house, solar and battery only. Nothing should be flagged high and the heat pump block stays hidden.",
  [(A, "Good morning. Did you find parking all right?"), (B, "We want solar on the roof and a battery in the cellar."),
   (A, "Do you own the house and live in it?"), (B, "Yes, it is ours and we live here."),
   (A, "Is the building listed?"), (B, "No, it was built in 2015."),
   (A, "Can scaffolding go up around the house?"), (B, "Yes, there is space on all sides for scaffolding."),
   (A, "When would you like it done?"), (B, "In two or three months would suit us.")],
  [fact("interests", ["pv", "battery"], 1, "solar on the roof and a battery"), fact("ownership", "owner_occupier", 3, "it is ours and we live here"),
   fact("listed_building", False, 5, "No, it was built in 2015"), fact("scaffolding_possible", True, 7, "space on all sides for scaffolding"),
   fact("timing", "2-3 months", 9, "In two or three months")],
  {"roof_a": photo("roof", [("roof_covering", "clay pantiles", 0.88)]), "cabinet_a": photo("meter_cabinet", [("cabinet_backing", "metal enclosure", 0.9), ("fuse_type", "circuit breakers", 0.92), ("free_space", "plenty", 0.8)]),
   "hak_a": photo("house_connection", [("main_fuse_rating_a", 63, 0.85)])},
  {"interests": ok(["PV", "Battery"]), "ownership": ok("Owner and primary residence"), "listed_building": ok("No"), "timing": ok("In 2-3 months"),
   "roof_tile_type": ok("Pantile"), "scaffolding": ok("Yes"), "meter_cabinet_replacement": ok("No"),
   "roof_photos": ok(["roof_a.jpg"]), "meter_cabinet_photos": ok(["cabinet_a.jpg"]), "house_connection_photos": ok(["hak_a.jpg"]),
   "existing_systems": {"value": [], "status": "missing"}},
  [])

visit("e02-tenant-listed", "A tenant in a listed building asks about a heat pump. No photos were taken. Both facts change the plan and every photo slot is missing.",
  [(A, "Thanks for the tea."), (B, "We are only interested in a heat pump, the oil heating is ancient."),
   (A, "Are you the owner?"), (B, "No, we rent. The landlord lives in Munich."),
   (A, "Is the house listed?"), (B, "Yes, it is a listed building, the whole row is."),
   (A, "How is your hot water made?"), (B, "There is a big storage tank in the basement."),
   (A, "When should this happen?"), (B, "Some time in the next six to twelve months.")],
  [fact("interests", ["heat pump"], 1, "only interested in a heat pump"), fact("ownership", "tenant", 3, "No, we rent"),
   fact("listed_building", True, 5, "it is a listed building"), fact("hot_water", ["tank"], 7, "big storage tank in the basement"),
   fact("timing", "6-12 months", 9, "next six to twelve months")],
  {},
  {"interests": ok(["Heat pump"]), "ownership": ok("Not the owner"), "listed_building": ok("Yes"), "timing": ok("In 6-12 months"),
   "hot_water": ok(["Hot water storage tank"]), "roof_photos": {"value": [], "status": "missing"},
   "hp_location_photos": {"value": [], "status": "missing"}, "hp_neighbour_distance": {"value": None, "status": "missing"}},
  ["listed", "not the owner", "house connection"])

visit("e03-photos-disagree", "Two roof photos show different coverings (a house and its extension). The tile type must be a conflict, never a silent pick.",
  [(A, "Shall we start with the roof?"), (B, "Sure. We want solar panels.")],
  [fact("interests", ["pv"], 1, "We want solar panels")],
  {"roof_main": photo("roof", [("roof_covering", "beaver tail clay tiles", 0.85)]), "roof_extension": photo("roof", [("roof_covering", "bitumen sheets", 0.82)])},
  {"interests": ok(["PV"]), "roof_tile_type": {"value": "Beaver tail", "status": "conflict"}, "roof_photos": ok(["roof_extension.jpg", "roof_main.jpg"]),
   "ownership": {"value": None, "status": "missing"}},
  ["tile type", "house connection"])

visit("e04-photos-only", "No conversation was recorded. Photos show a fibre cement roof and an old cabinet. Questions only a person can answer stay missing.",
  None, [],
  {"roof_1": photo("roof", [("roof_covering", "corrugated fibre cement sheets", 0.9), ("roof_obstacle", "skylight", 0.8)]),
   "cabinet_1": photo("meter_cabinet", [("cabinet_backing", "wooden board", 0.9), ("fuse_type", "screw fuses", 0.85)]),
   "hak_1": photo("house_connection", [("main_fuse_rating_a", 35, 0.8)])},
  {"roof_tile_type": ok("Other"), "meter_cabinet_replacement": ok("Yes"), "interests": {"value": [], "status": "missing"},
   "ownership": {"value": None, "status": "missing"}, "timing": {"value": None, "status": "missing"}, "house_connection_photos": ok(["hak_1.jpg"])},
  ["asbestos", "meter cabinet", "obstacles"])

visit("e05-blurred-photos", "Every photo is unusable. The owner names the roof material. The roof answer rests on the statement alone and the photo slots are not filled with blurred files.",
  [(A, "What is on the roof?"), (B, "Those grey corrugated Eternit sheets from the seventies."),
   (A, "And what are you after?"), (B, "Solar and a wallbox for the new car."),
   (A, "Do you own the place?"), (B, "I own it but my daughter lives here, I am the landlord.")],
  [fact("roof_covering", "corrugated Eternit sheets", 1, "grey corrugated Eternit sheets"), fact("interests", ["pv", "wallbox"], 3, "Solar and a wallbox"),
   fact("ownership", "owner_only", 5, "I am the landlord")],
  {"roof_dark": photo("roof", [("roof_covering", "tiles", 0.3)], usable=False), "cabinet_glare": photo("meter_cabinet", [], usable=False)},
  {"roof_tile_type": ok("Other"), "interests": ok(["PV", "Wallbox"]), "ownership": ok("Owner only"),
   "roof_photos": {"value": [], "status": "missing"}, "meter_cabinet_photos": {"value": [], "status": "missing"},
   "meter_cabinet_replacement": {"value": None, "status": "missing"}},
  ["asbestos", "blurred", "house connection"])

visit("e06-unsure-estimates", "The distance to the neighbour is a rough estimate from one photo and the owner is guessing about the cabinet. Both must go to a person with the proposed value kept.",
  [(A, "What would you like?"), (B, "A heat pump and solar."),
   (A, "Is the meter cabinet recent?"), (B, "I think it was replaced at some point, probably, I am not sure."),
   (A, "How do you heat water?"), (B, "With a storage tank next to the boiler.")],
  [fact("interests", ["heat pump", "pv"], 1, "A heat pump and solar"), fact("meter_cabinet_state", "replaced", 3, "I think it was replaced at some point", 0.5, True),
   fact("hot_water", ["tank"], 5, "storage tank next to the boiler")],
  {"garden": photo("heat_pump_location", [("distance_to_neighbour_m", 12, 0.5)])},
  {"interests": ok(["PV", "Heat pump"]), "hp_neighbour_distance": {"value": "10-20 m", "status": "needs human"},
   "meter_cabinet_replacement": {"value": "No", "status": "needs human"}, "hot_water": ok(["Hot water storage tank"]),
   "hp_location_photos": ok(["garden.jpg"])},
  ["house connection"])

print(f"Wrote {len(list(OUT.iterdir()))} visits to {OUT.relative_to(ROOT)}")
