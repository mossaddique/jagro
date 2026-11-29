# Operational Runbook

Comprehensive guide for local execution, offline simulation, testing, provider configuration, iOS client builds, and cloud deployment.

## 1. Prerequisites

- Node.js 22.18 or later (Node 24 recommended). Runs native TypeScript without transpilation.
- Python 3.10 or later (for scripts/accept.py and eval tooling).
- Zero npm install required. No third-party packages to download.

## 2. Local Startup

### Standard Startup
```bash
make serve
```
The workspace starts at `http://127.0.0.1:4173`. Open `/visits` for visit overviews or `/design` for design tokens.

### Zero-Key Mock and Demo Startup
Run completely offline with zero API keys and no outside network calls:
```bash
node packages/web/src/server.ts --offline
```
Or with seeded demo visits:
```bash
JAGRO_MODE=mock make serve
```
Click "Load the seven made-up visits" on the overview page to populate baseline demonstration data.

## 3. Running Validation Checks and Tests

Execute the complete quality gate before committing any change:
```bash
make check
```
This target executes four sequential checks:
1. `bash scripts/check_copy.sh`: Enforces brand copy rules (no forbidden dashes, arrows, emoji, or hype words).
2. `python3 scripts/check_design.py design/tokens.css`: Verifies WCAG contrast ratios and color vision deficiency distances.
3. `node --test tests/*.test.ts`: Runs the full suite of unit and integration tests.
4. `python3 scripts/accept.py`: Runs end-to-end acceptance checks across CLI pipelines and fixtures.

Additional test commands:
```bash
make test    # Run unit tests only
make accept  # Run acceptance tests only
make eval    # Run automated evaluation across eval visit cohorts
```

## 4. Adding a New Model Provider

To integrate an additional AI provider into Jagro:
1. Open `packages/providers/src/index.ts`.
2. Implement the standard model dispatch signature:
   ```typescript
   export async function callProvider(prompt: string, opts: ProviderOptions): Promise<ProviderResponse>
   ```
3. Support SHA-256 caching by reading and writing cached responses under `<visitDir>/.cache/`.
4. Add the provider name and model identifiers to `config/models.json`.
5. Expose necessary credentials in `.env.example` using the prefix `JAGRO_SECOND_*` or `JAGRO_PROVIDER_*`.
6. Add unit tests under `tests/` verifying that offline mode operates correctly when the provider key is unset.

## 5. Building the Native iOS App

The native companion app is located in `ios/`:
1. Open `ios/Jagro.xcodeproj` in Xcode 16 or later.
2. Select an iPhone Simulator target (such as iPhone 16 Pro).
3. Ensure the local workspace server is running (`make serve`).
4. Update `Info.plist` or app configuration if connecting to a custom local IP address instead of `127.0.0.1`.
5. Build and run (Cmd + R). Verify offline capture, local photo caching, and sync upload.

## 6. Deploying to Beam and Vercel

Jagro uses a split architecture: Beam for compute and storage, Vercel for the edge proxy.

### Beam Backend Container
1. Build the production container using the root Dockerfile:
   ```bash
   docker build -t jagro-backend .
   ```
2. Deploy to Beam with persistent volume mounting for the `data/` directory.
3. Note the assigned deployment URL (e.g. `https://jagro-api.beam.cloud`).

### Upstream Sync and Vercel Deployment
1. Sync the upstream Beam URL to update `config/upstream.json` and `vercel.json`:
   ```bash
   node scripts/sync_upstream.mjs https://jagro-api.beam.cloud
   ```
2. Deploy the edge proxy to Vercel:
   ```bash
   vercel --prod
   ```
3. Set environment variables on Vercel:
   - `JAGRO_ALLOWED_ORIGINS=https://jagro.vercel.app`
   - `SESSION_SECRET=<random-32-byte-hex>`
