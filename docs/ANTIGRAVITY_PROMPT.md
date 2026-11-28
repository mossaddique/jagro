# Prompt for Antigravity

Model: Orchestrator. If its row offers a planner choice, pick Carbon when listed, Neon
otherwise. Before you paste: unzip this folder, put Reonic's data in `data/reonic/`, copy
`.env.example` to `.env` and add the Gemini key. Open the folder as the workspace and paste
everything below the line.

---

Continue and finish Jagro in this workspace. It is a site visit copilot for solar, battery
and heat pump installers: it takes the photos and the conversation from a home visit,
fills the installer's checklist, shows the evidence for every answer, and flags what is
missing, contradictory or easy to overlook. It is my solo entry for Reonic's Site Visit
Copilot track at Big Berlin Hack. Submission closes Sunday 29 November 2026 at 14:00 CET
and I want it usable on Monday. It has to work. I review every wave.

Most of it is built. The pipeline, the four model stages, the provider module, the command
line, the workspace and the tests exist and pass. What has never happened is a run against
a real model on real photos. That is your first job. This is not a rewrite: extend the
code that is here, keep it dependency-free, and keep every test passing.

Start like this, without asking:

1. Run `make check`. It must pass before you change anything. Then run `make serve`,
   press "Load the seven made-up visits", and look at the overview, one visit and /design.
2. Read, in this order: docs/HANDOFF.md, AGENTS.md, docs/BRIEF.md, docs/PRODUCT_SPEC.md,
   acceptance/ACCEPTANCE.md, packages/pipeline/src (all files), packages/providers/src,
   packages/web/src/server.ts, packages/web/src/dashboard.ts, tests/, prompts/, config/, docs/UX.md, docs/LOCAL_MODE.md,
   distil/RUNLOG.md, design/DESIGN.md, BRAND.md, docs/GOOGLE_ACCOUNT_NOTES.md,
   knowledge/google-temporary-account.md, and everything in data/reonic/. AGENTS.md is
   binding.
3. Install the skills listed in AGENTS.md. Report any that fail and carry on.
4. Post a plan artifact of at most 20 lines: the ten tasks in docs/HANDOFF.md with an
   owner and a clock time each. Then start. Do not wait for approval.

Then work through docs/HANDOFF.md in its order:

5. Tasks 1 to 3 yourself, first, in the main workspace: confirm the Gemini model names with
   the Gemini skill, fill one real visit from data/reonic/, show me ten observation files
   and the facts with their quotes, fix prompts and validation, then map every template.
   Show me the result page before moving on.
6. After that, run the subagents in .agents/agents/ concurrently, each in its own Git
   worktree (workspace option branch), in the background: evals (task 4), workspace-ui
   (task 5), integrations (tasks 6 to 8), perception (task 9), site-and-docs (task 10),
   verifier (checks every branch before merge). You plan, integrate and review. Never put
   two agents in one folder. Merge only after verifier passes and `make check` is green.
7. Use the browser subagent to open every page at desktop width and at 390 pixels and save
   the screenshots to docs/screens/ before calling a page done.
8. After task 4, run egm-review once on docs/PRODUCT_SPEC.md and then egm-resolve; show me
   the findings and wait. Run egm-drift-report on Sunday at 11:00.
9. At the end of each task, tell me in five lines: what passes, what fails, what you hid
   because it is not ready, the model calls spent, and what is next.

Quality bar:

- An answer is never filled without evidence that exists. A quote must be in the segment
  it cites. Conflicts show every source. Missing stays missing. Verify may only downgrade.
- Do not edit scripts/accept.py, fixtures/ or fixtures/expected/, and never special-case a
  fixture or a file name. I will run the same commands on a visit you have not seen.
- Keep to the call budget: at most N + 2 model calls for a new visit with N photos in
  cloud mode, none to reopen, correct or view. Every outside call goes through
  packages/providers. Add a test for each new adapter against the stand-in server in
  tests/stages.test.ts.
- Every screen follows design/DESIGN.md and docs/UX.md and uses only design/tokens.css and
  design/components.css. Numbers on the overview are counted from saved results and say
  out of what; no invented metric, trend or saving.
- No new runtime dependency without asking me. No stubs, mock data, TODO comments or
  placeholder text in anything a user can reach. Hide what is not finished and list it as
  not built in the README.
- Every claim in README.md and site/index.html is true of the code at that commit. The
  README quotes only numbers from evals/report.json or distil metrics, and says which
  visits they come from. No invented numbers, users or testimonials.
- Four partner technologies working at submission: Gemini, Gradium, Tavily, Aikido. Then
  the local model. Then Vonage, then ClickHouse, only after the final gate passes.
- Reonic's data stays in data/reonic/ and is never committed. `make check` passes before
  every commit. Small commits with plain messages. No API keys and nothing from knowledge/
  in git. No tool, model or assistant credit lines anywhere.
- If something fails twice or you are unsure, stop and ask me. Do not guess.

Ask me now, in one message, for what is not in the workspace: the Gradium and Tavily keys,
anything missing from data/reonic/, and where I will host on Monday.
