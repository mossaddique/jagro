# Architecture and Product Decisions

Key technical and product decisions recorded with context, choices, and trade-offs.

## ADR 01: Zero Runtime npm Dependencies

- Context: Installing npm packages introduces supply-chain vulnerabilities, build churn, version drift, and slow installs in constrained environments.
- Decision: Use native Node.js 22.18+ features exclusively (native TypeScript type stripping, node:test runner, built-in fetch, node:crypto, and node:sqlite). Zero dependencies in package.json.
- Trade-off: Helper functions for HTTP routing, multipart parsing, and SVG generation must be authored cleanly in-house rather than imported from external libraries.

## ADR 02: Split Probabilistic and Deterministic Pipeline Stages

- Context: LLMs are non-deterministic and can produce hallucinated values, misapplied rules, or ungrounded claims when asked to perform end-to-end evaluation.
- Decision: Confine LLMs to perceptual extraction (Stage 1 Perceive, Stage 2 Listen) and negative verification (Stage 4 Verify). Keep checklist conditional logic (Stage 3 Reconcile) and regulatory risk detection (Stage 5 Flag) entirely deterministic in pure TypeScript.
- Trade-off: Requires strict intermediate schemas (Observation, TranscriptStatement, Evidence) and comprehensive unit tests for reconciliation algorithms.

## ADR 03: ModelProvider Interface and SHA-256 Cassette Replay

- Context: Developing against live LLM APIs incurs network latency, cost, and API flakiness, making continuous integration unstable.
- Decision: Route all external model calls through a unified ModelProvider interface in packages/providers/. Hash request payloads using SHA-256 and store exact responses on disk in .cache/ cassettes.
- Trade-off: Initial fixtures require recording authentic responses once. Subsequent tests and demos run offline with zero network access and complete determinism.

## ADR 04: Keyless Open-Data Prefill with Outside Provenance

- Context: Field consultants lose valuable time manually typing address coordinates, parcel boundaries, and solar potential that are publicly accessible.
- Decision: Prefill baseline property data from public registries and open geocoding APIs before the physical visit. Tag all such answers with provenance: "outside".
- Trade-off: On-site consultant observations always supersede outside prefill data during conflict reconciliation.

## ADR 05: Guided Homeowner Upload and Communication Flow

- Context: Homeowners are often missing paperwork (such as annual electricity bills or meter clearance documentation) during the initial physical walk-through.
- Decision: Provide lightweight, signed, tokenized upload links (/u/:token) sent via SMS or WhatsApp, allowing homeowners to upload documents directly from their mobile browser without creating accounts.
- Trade-off: Uploaded assets must undergo automated validation and antivirus/content verification before ingestion into visit storage.

## ADR 06: Four-Team Readiness Gates

- Context: Sales, structural engineering, electrical planning, and installation crews require different subsets of visit data before taking ownership.
- Decision: Implement four clear readiness gates (Sales Readiness, Structural Readiness, Electrical Readiness, Installation Readiness) with deterministic criteria rather than a vague percentage completion.
- Trade-off: Visits can achieve Sales Readiness while remaining blocked for Installation Readiness if electrical or structural hazards are detected.

## ADR 07: Native SwiftUI Offline Outbox Architecture

- Context: Field consultants frequently visit basements, rural sites, and shielded plant rooms with zero cellular data connectivity.
- Decision: Build the companion mobile client in native SwiftUI using a write-ahead local outbox. All photos, voice notes, and checklist edits persist immediately to local storage and sync to the server when network returns.
- Trade-off: Requires idempotency keys and server-side conflict detection when merging pending outbox submissions.
