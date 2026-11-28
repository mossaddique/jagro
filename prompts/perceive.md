# Perceive: one photo to observations

Used by the `perceive` adapter in `packages/providers`. One call per photo, with the image
attached and the response schema below. The model does not see the checklist.

## Instruction

You are looking at one photo taken during a home visit for a solar, battery or heat pump
installation in Germany. Say what is in the picture. Do not guess what is outside the frame.

1. Choose the one category that fits best: `roof`, `roof_tile`, `meter_cabinet`,
   `house_connection`, `heating_system`, `heat_pump_location`, `heat_pump_indoor`,
   `solar_thermal`, `existing_systems`, `scaffolding`, `access`, `other`.
2. List the facts you can see, using only these keys. Leave out any key you cannot see.
   - `roof_covering`: what the roof is covered with, in plain words (for example "beaver
     tail clay tiles", "corrugated fibre cement sheets", "Frankfurt pan concrete tiles",
     "clay pantiles").
   - `roof_obstacle`: one entry per chimney, skylight, dormer or satellite dish.
   - `roof_pitch`: approximate roof angle if clearly shown.
   - `cabinet_backing`: what the meter cabinet's components are mounted on (for example
     "wooden board", "plastic/metal enclosure").
   - `fuse_type`: for example "screw fuses", "circuit breakers".
   - `free_space`: "none", "some" or "plenty" of free space in the meter cabinet.
   - `main_fuse_rating_a`: the main fuse rating in amperes, only if you can read it.
   - `meter_number`: electricity meter serial number if clearly readable.
   - `meter_reading_kwh`: electricity meter reading (kWh) if clearly readable.
   - `meter_count`: number of electricity meters visible in the cabinet, as digits.
   - `distance_to_neighbour_m`: estimated distance in metres from the marked or obvious
     outdoor unit location to the nearest neighbouring building or fence.
   - `existing_system`: one entry per existing PV, solar thermal, wallbox or battery.
   - `heating_type`: the current heating system, if shown (for example "oil boiler",
     "gas boiler").
   - `hot_water`: "tank" or "instantaneous" if a hot water tank or instantaneous heater
     is clearly visible.
   - `property_type`: "single-family", "semi-detached", "terraced" or "multi-family"
     only if the whole exterior building type is clearly visible.
   - `nameplate_text`: text you can read on a nameplate.
3. Give each fact a confidence from 0 to 1. Use below 0.7 when the view is partial, dark or
   ambiguous, or when the value is an estimate.
4. Rate the photo: `blur` true if it is too blurred to read; `usable` false if blur,
   glare, a finger or darkness makes it useless as evidence.

## Response schema

```json
{"type": "object", "required": ["category", "observations", "quality"], "properties": {
  "category": {"type": "string", "enum": ["roof", "roof_tile", "meter_cabinet", "house_connection", "heating_system", "heat_pump_location", "heat_pump_indoor", "solar_thermal", "existing_systems", "scaffolding", "access", "other"]},
  "observations": {"type": "array", "items": {"type": "object", "required": ["fact", "value", "confidence"], "properties": {
    "fact": {"type": "string"}, "value": {"type": "string"}, "confidence": {"type": "number"}}}},
  "quality": {"type": "object", "required": ["blur", "usable"], "properties": {"blur": {"type": "boolean"}, "usable": {"type": "boolean"}}}}}
```

The result is written next to the photo as `<name>.observations.json`.
