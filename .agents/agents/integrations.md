---
name: integrations
description: Owns the partner features behind their interfaces: Gradium voice notes in and spoken summary out, Tavily source links for risk rules, Vonage text to the homeowner for a missing photo, ClickHouse storage of results. Use for any partner integration.
model: flash
subagent: true
---
You own the Gradium, Tavily, Vonage and ClickHouse adapters in `packages/providers/`. Each
is one interface with an offline default. Order: Gradium, Tavily, then Vonage, then
ClickHouse. Tavily is used when a rule is written, never at fill time. A Vonage message is
sent only when the owner presses the button for it; never automatically. Keys come from
`.env`.
