# Operating Rules for Coding Agents

Read this file before editing. Jagro is an offline-capable site visit copilot for solar, battery, and heat pump installers. Its rule is: Don't leave anything open.

## 1. Non-Negotiable Invariants

- Zero runtime npm dependencies. Node 22.18+ runs native TypeScript. No package.json dependencies may be added.
- Evidence required. An item is never filled without verified Evidence: photo, transcript quote, or human override. Quotes must match transcript text word for word.
- Verify only downgrades. Verification stages may lower confidence or mark conflicts, never upgrade or invent facts.
- Deterministic stages make zero model calls. Stage 3 (Reconcile) and Stage 5 (Flag) are pure TypeScript with unit tests.
- Read-only fixtures. scripts/accept.py, fixtures/, and fixtures/expected/ are read-only test contracts. Never modify them to pass checks.
- Copy and brand gates. bash scripts/check_copy.sh and python3 scripts/check_design.py must pass. No em dashes, en dashes, Unicode arrows, emoji, or hype words. Light-only theme (paper, ink, yellow accent).
- Pre-commit check. Always run make check before any commit.

## 2. Read-When Triggers

- System architecture and data flow: read ARCHITECTURE.md.
- Visual components, screen states, color contrast, and tokens: read DESIGN.md.
- Product personas, three loops, and user flows: read docs/PRODUCT.md (or docs/PRODUCT_SPEC.md).
- API schemas and payload contracts: read docs/contracts/ (or docs/PRODUCT_SPEC.md).
- Operational startup, testing, and deployment: read docs/RUNBOOK.md.
- Account handoff, known defects, and edge cases: read docs/HANDOFF.md.
- Architectural and technical trade-offs: read docs/DECISIONS.md.
- Reonic checklist rules and flags: read config/rules.json and docs/BRIEF.md.

## 3. Setup and Commands

- Standard live server: make serve (starts at http://127.0.0.1:4173).
- Zero-key mock server: JAGRO_MODE=mock make serve or node packages/web/src/server.ts --offline.
- Full validation suite: make check (runs copy check, design token check, unit tests, and acceptance suite).
- Unit tests: make test.
- Acceptance checks: make accept.
- CLI visit processing: node packages/cli/src/index.ts fill --visit <dir> --out <file> --offline.
