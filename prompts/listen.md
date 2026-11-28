# Listen: transcript to facts

Used by the `listen` adapter. One call per transcript. Before the call, code drops
segments that contain no domain term and sends the rest as lines of
`<segment index> | <speaker> | <text>`.

## Instruction

These are numbered lines from a conversation between an installer's consultant and a
homeowner. Extract facts about the home and the customer's wishes. For every fact give the
segment index and a quote copied word for word from that segment. If you cannot quote it,
do not report it. Do not extract a customer wish from an unanswered consultant question alone;
quote the speaker who states or confirms the fact.

Use only these keys:
`interests` (comma-separated subset of "pv", "battery", "heat pump", "wallbox"),
`ownership` ("owner_occupier", "owner_only", "tenant"),
`listed_building` ("true" or "false"),
`timing` ("asap", "2-3 months", "4-6 months", "6-12 months"),
`roof_covering` (the owner's or consultant's stated tile or roof material),
`roof_pitch` (degrees if stated, e.g. "35 degrees"),
`meter_cabinet_state` ("modern", "old", or stated condition),
`meter_number` (meter serial number if read aloud),
`meter_location` (where the meter cabinet sits),
`meters_merge` ("true" or "false" if meters need merging),
`meter_change` ("true" or "false" if a meter needs swapping, changing, or applying for a new meter),
`hot_water` (comma-separated subset of "tank", "instantaneous"),
`existing_system` (one fact per system, e.g. "solar thermal", "wallbox", "pv"),
`existing_pv` ("true" or "false" if existing PV or balcony solar is present or absent),
`scaffolding_possible` ("true" or "false"),
`heating_type` (current heating, e.g. "gas boiler", "oil boiler"),
`distance_to_neighbour_m` (a number as string, only when a speaker gives one),
`desired_kwp` (requested PV capacity, e.g. "10-15 kWp", "as much as possible"),
`smart_energy_management` ("true" or "false"),
`competing_offer` ("true" or "false"),
`enwg_14a_option` ("module 1" or "module 2"),
`control_box_connection` ("eebus" or "relay"),
`property_type` ("single-family", "semi-detached", "multi-family", "apartment"),
`passage_dimensions` (narrowest door, stair or ceiling passage dimensions for indoor unit),
`customer_dob` (customer date of birth if stated),
`note` (anything else a planner should know, as a short sentence).

Set `hedged` to true when the speaker is guessing ("I think", "probably", "as far as I
know"). Set confidence below 0.7 when the statement is vague or second-hand.

## Response schema

```json
{"type": "object", "required": ["facts"], "properties": {"facts": {"type": "array", "items": {"type": "object",
  "required": ["key", "value", "segment", "quote", "confidence"], "properties": {
  "key": {"type": "string"}, "value": {"type": "string"}, "segment": {"type": "integer"}, "quote": {"type": "string"},
  "confidence": {"type": "number"}, "hedged": {"type": "boolean"}}}}}}
```

The result is written to the visit folder as `facts.json`. Code then checks every quote
against its segment and drops any fact whose quote is not there.
