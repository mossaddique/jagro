# Notes on the Google temporary hackathon account

Source: Google's guide at https://goo.gle/hackathon-account. A copy sits in `knowledge/`
for the coding agent; that folder is git-ignored and is not published.

## Rules that can end the project

- The temporary account is deleted about a day after the event. Everything worth keeping
  must be in this repository or exported before then. Nothing in production may depend on it.
- Never commit an API key. A leaked key gets the project's keys revoked. Deleting the key in
  a later commit is not enough because it stays in history: revoke it in AI Studio and create
  a new one.
- Keep usage at normal hackathon levels. Thousands of requests can mean disqualification.

## Setup

- Use a separate browser profile for the temporary account.
- API key: AI Studio, API keys page. Import the project first if no key is listed.
- Antigravity: do not use the main sign-in button, which gives free-tier quota. Use the
  small link under it, choose the temporary account, paste the project id from AI Studio,
  choose the global region and keep "Use agent platform" selected.
- Install the Gemini skill (https://github.com/google-gemini/gemini-skills) so the agent
  knows the current models.

## When it breaks

| Symptom | Cause | Fix |
|---|---|---|
| Error 429 | Project spend cap reached | Raise the cap a little on the AI Studio spend page |
| Error 503 or "model overwhelmed" | A new model is overloaded | Retry with backoff or switch to an older model |

## Coding guidelines Google recommends, adopted here

One file per feature. A docstring on every function. Model names and other settings in one
config file. A feature list kept current in `design/DESIGN.md`. Every Gemini call logged with
model, prompt and config, without inline data.
