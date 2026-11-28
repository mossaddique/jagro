# Map: a checklist template to the fact vocabulary

Every installer builds their own checklist, so item titles differ. This call runs once per
template and its result is cached next to the template as `checklist.mapping.json`.
Reconcile then stays plain code.

## Instruction

Here is a checklist template and the list of fact keys the pipeline can produce (see
`prompts/perceive.md` and `prompts/listen.md`), plus the derived boolean facts provided
(`meter_cabinet_outdated` and `has_solar_thermal`). For each Radio or Checkbox item, say which
fact key answers it, and for each part which fact values select it. For each Image part,
say which photo category fills it. Use `heat_pump_indoor` for indoor heat pump and indoor wall
penetration photos, and `heat_pump_location` for outdoor heat pump and outdoor wall penetration
photos. When no fact or photo category fits an item (such as installer quality-check checkboxes
or legal forms like a power of attorney), leave `fact` or `category` as the empty string `""`;
do not force a match. Include common visual phrasing synonyms in `when` for tile types (for
example `"profiled concrete"` and `"interlocking concrete"` alongside `"Frankfurt pan"`).

## Response shape

```json
{"choices": [{"item": "<item id>", "fact": "<fact key or null>", "parts": [{"part": "<part id>", "when": ["<value fragment>"]}]}],
 "slots": [{"item": "<item id>", "part": "<part id>", "category": "<photo category or null>"}]}
```

Until this stage exists, `config/mapping.json` matches items by title keywords. On Reonic's
example template that leaves a number of items with no rule; they come out as "Missing"
with the reason "No source answers this item yet".
