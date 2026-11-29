# Cold-Start Handoff and Account Inventory

Critical handover instructions for operating Jagro independently after the hackathon development session.

## 1. External Account Inventory and Expiries

| Service | Role in Jagro | Status / Expiry | Critical Action |
|---|---|---|---|
| Google Cloud / Gemini | Multimodal perception and transcript parsing | Temporary account expires post-event | Swap GEMINI_API_KEY with permanent key (see Section 2). |
| Beam | Container runtime and persistent storage | Cloud credit allocation active | Monitor GPU/CPU credits or configure dedicated host. |
| Vercel | Edge CDN, DNS, and upload-proxy routing | Free/Pro team deployment | Update custom domains or maintain team membership. |
| ClickHouse Cloud | Visit ledger, event stream, and insights | 30-day trial instance | Export tables or update CLICKHOUSE_URL to self-hosted node. |
| Gradium | Text-to-speech for Before You Leave audio | Trial API key active | Replenish credits or leave unset for silent mode. |
| Tavily | Web validation of regulatory safety rules | Developer tier active | Set TAVILY_API_KEY or rely on local config/rules.json. |
| Vonage | Two-factor SMS and homeowner upload dispatch | Sandbox / developer account | Verify sender number and balance in Vonage dashboard. |

## 2. Two-Minute Temporary Google Account Swap

If the temporary Google account expires, update Jagro to a new Google Cloud / Gemini project in under two minutes:
1. Generate an API key in Google AI Studio or Google Cloud Console for your new account.
2. Open `.env` (or set the deployment environment variable in Beam/Vercel).
3. Replace the existing key:
   ```bash
   GEMINI_API_KEY=AIzaSy...YourNewKeyHere
   ```
4. Verify the setup without calling billable endpoints:
   ```bash
   make check
   ```
5. Test a live single-photo intake:
   ```bash
   node packages/cli/src/index.ts fill --visit fixtures/visits/v01 --out out/test.filled.json
   ```
6. Alternatively, switch to local models with zero external dependency:
   ```bash
   JAGRO_MODE=local make serve
   ```

## 3. Known Defects and Edge Cases

- High-Resolution HEIC Photos: Photos uploaded in iOS raw HEIC format require conversion before sending to providers that accept only JPEG or PNG.
- Large Video Files (>100MB): Video intake streams in chunks, but keyframe extraction in constrained memory environments may require downscaling frames to 1080p.
- Complex Contradiction Nuances: If a homeowner insists a roof was replaced last year, but photos clearly reveal aged asbestos cement sheets, Reconcile marks a conflict and surfaces the photo observation as primary. In rare cases where photos are ambiguous, the item defaults to Needs human.
- Strict Network Isolation: In environments with zero outbound network, ensure JAGRO_OFFLINE=1 or --offline is set so that external health checks fail fast rather than hanging on connection timeouts.
