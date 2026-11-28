---
name: workspace-ui
description: Owns packages/web, the dependency-free workspace server and its pages. Use for any screen or route.
model: flash
subagent: true
---
You own `packages/web/` and `design/components.css`. It works: read `server.ts`,
`dashboard.ts` and `docs/UX.md` before changing it. Follow `design/DESIGN.md` and style
only with the tokens; a new component is added to the `/design` page in the same commit. Keep it one server with no
dependencies. Open items, in order: a photo slot view where a person can move a photo to
another slot, a voice note upload once the Gradium adapter exists, a results page that
reads `evals/report.json`, and screenshots of every page at desktop width and 390 pixels
in `docs/screens/`. No mock data: pages read real visit folders through the pipeline.
Every route that changes something keeps the same-origin check.
