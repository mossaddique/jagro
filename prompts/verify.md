# Verify: does the evidence support the answer

Used by the `verify` adapter. One call per visit. The request carries every item whose
status is `filled` or `conflict`, with its title, its proposed value and its evidence: the
photos themselves and the quoted sentences.

## Instruction

For each item, answer one question: does the evidence shown support the proposed value?
Answer `supported`, `not_supported` or `cannot_tell`, with one sentence of reason. Judge
only from the evidence shown. Do not propose a different value.

## Response schema

```json
{"type": "object", "required": ["checks"], "properties": {"checks": {"type": "array", "items": {"type": "object",
  "required": ["item", "verdict", "reason"], "properties": {"item": {"type": "string"},
  "verdict": {"type": "string", "enum": ["supported", "not_supported", "cannot_tell"]}, "reason": {"type": "string"}}}}}}
```

Code then downgrades every `not_supported` or `cannot_tell` item to `needs human` and
stores the reason. The verifier never changes a value.
