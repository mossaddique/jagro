# Listen: transcript to facts

Used by the `listen` adapter. One call per transcript. Before the call, code drops
segments that contain no domain term and sends the rest as lines of
`<segment index> | <speaker> | <text>`.

## Instruction

These are numbered lines from a conversation between an installer's consultant and a
homeowner. Extract facts about the home and the customer's wishes. For every fact give the
segment index and a quote copied word for word from that segment. If you cannot quote it,
do not report it.

Use only these keys:
`interests` (list of "pv", "battery", "heat pump", "wallbox"), `ownership`
("owner_occupier", "owner_only", "tenant"), `listed_building` (true or false), `timing`
("asap", "2-3 months", "4-6 months", "6-12 months"), `roof_covering` (the owner's own
words), `meter_cabinet_state` ("modern", "old", or the owner's words), `hot_water` (list of
"tank", "instantaneous"), `existing_system` (one fact per system), `scaffolding_possible`
(true or false), `heating_type`, `distance_to_neighbour_m` (a number, only when the
speaker gives one), `note` (anything else a planner should know, as a
sentence).

Set `hedged` to true when the speaker is guessing ("I think", "probably", "as far as I
know"). Set confidence below 0.7 when the statement is vague or second-hand.

## Response schema

```json
{"type": "object", "required": ["facts"], "properties": {"facts": {"type": "array", "items": {"type": "object",
  "required": ["key", "value", "segment", "quote", "confidence"], "properties": {
  "key": {"type": "string"}, "value": {}, "segment": {"type": "integer"}, "quote": {"type": "string"},
  "confidence": {"type": "number"}, "hedged": {"type": "boolean"}}}}}}
```

The result is written to the visit folder as `facts.json`. Code then checks every quote
against its segment and drops any fact whose quote is not there.
