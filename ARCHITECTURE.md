# Architecture

High-signal technical architecture and data flow map for Jagro.

## 1. System Overview and Packages

Jagro is structured as a monorepo with zero runtime npm dependencies. It runs directly on Node 22.18+ with native TypeScript execution.

```
jagro/
  packages/
    pipeline/    checklists, deterministic reconcile, rule flags, and model stages
    providers/   isolated outside API adapter (Gemini, OpenAI, Gradium, Tavily, Vonage, ClickHouse)
    web/         HTTP server, server-rendered UI, REST endpoints, and SSE feeds
    cli/         command-line runner for offline intake, batch eval, and HTML reports
  ios/           native SwiftUI field companion with local offline outbox and sync engine
  config/        model caps, risk rules, and upstream routing declarations
  data/          local visit files, cache cassettes, quotas, and ledger persistence
```

## 2. Pipeline Stages (0 to 5)

The core processing pipeline splits probabilistic model extractions from deterministic checklist assembly.

### Stage 0: Video Intake and Keyframe Extraction (Optional)
Extracts keyframes and audio tracks from uploaded MP4 site walkthrough videos. Keyframes feed Stage 1, while audio feeds Stage 2.

### Stage 1: Perceive (Probabilistic)
Processes photos independently using vision models. Extracts observed physical attributes: roof covering material, meter cabinet state, inverter mounting area, cable routing, obstacles, and photo quality. Perceive never sees the checklist template.

### Stage 2: Listen (Probabilistic)
Processes homeowner audio notes or transcribed dialog into timestamped quote segments. Extracts grounded statements. Every statement must cite a verbatim quote present in the transcript segment.

### Stage 3: Reconcile (Deterministic)
Evaluates Reonic checklist templates (Block -> Segment -> Item) with conditional visibility rules. Merges observations, transcript statements, and outside data into checklist answers.
- Values must match item schema options.
- If distinct sources contradict each other, marks conflict and retains all sources.
- Never resolves conflicts silently.

### Stage 4: Verify (Probabilistic)
Audits tentative answers against raw evidence. Verification can only downgrade an answer (for example, marking low confidence or flagging an ambiguity). It cannot invent facts or upgrade confidence.

### Stage 5: Flag (Deterministic)
Applies safety and regulatory risk rules from config/rules.json without model calls. Generates high, medium, or low risk flags:
- Asbestos roof (TRGS 519)
- Outdated meter cabinet needing upgrade (VDE-AR-N 4100 / TAB)
- Listed building constraints (Denkmalschutz)
- Main fuse unknown or unreadable
- Property ownership clarification needed
- Photo quality issues (blur or darkness)

## 3. Supplementary Data and Interaction Flows

### Outside Data Prefill
Retrieves public parcel data, solar potential, and geocoded coordinates before the visit starts. Prefilled answers carry outside provenance and are clearly distinguished from on-site evidence.

### Guided Capture
Calculates checklist gaps in real time. Prompts the field consultant on site with missing requirements before they leave the property.

### Homeowner Chat and Upload Link
Generates secure signed upload links (/u/:token) allowing homeowners to submit missing electrical bills or photos. Updates checklist state automatically via webhooks.

### Team Readiness Gates
Evaluates visit completeness across four functional milestones:
1. Sales Readiness (pricing and initial proposal viability)
2. Structural Readiness (roof condition, statics, and hazard flags)
3. Electrical Readiness (meter cabinet, grid connection, and main fuse)
4. Installation Readiness (all items filled, zero unresolved high risks)

### Provider Interface and Cassette Replay
All outside API calls pass through packages/providers/. Every call is hashed by SHA-256 and saved to .cache/ cassettes. Tests and demo workflows replay saved cassettes with zero network calls and zero token consumption.

### Deployment Split: Beam and Vercel
- Vercel hosts the edge static site and proxies dynamic workspace traffic via upload-proxy rewrites.
- Beam runs the stateful Node.js container with attached persistent storage, handling heavy video processing, CLI pipelines, and real-time SSE streams.

### ClickHouse Ledger
Stores structured visit states, item change events, eval scores, and latency metrics over HTTPS for cross-visit operational analytics.
