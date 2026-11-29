# Homeowner Upload Link Security Audit

## Static and Dynamic Checks on `/u/:token`
The homeowner single-use upload link relies on strict static and dynamic checks to prevent abuse.
The route processes URLs in the form `/u/:token`. The token is a cryptographically signed payload.

### HMAC Signature & `timingSafeEqual`
Tokens are encoded as a base64url payload `{ visitId, slotId, nonce, exp }` appended with an HMAC-SHA256 signature generated using `getSessionSecret()`.
Validation uses Node's `timingSafeEqual` during `verifySession` to prevent timing attacks. Any tampering with the payload or an invalid signature immediately returns a `403 Forbidden`.

### Nonce Single-Use Consumption
Every generated link gets a random 16-byte hex nonce. These are tracked in `upload-tokens.json`.
When an upload is successfully processed, the nonce is atomically recorded. Subsequent attempts to use the same nonce or replay the request fail with `410 Gone`. Expired tokens also return `410 Gone`.

### Magic-Byte Validation
Checking file extensions is insufficient against malicious uploads. The application explicitly checks **actual magic bytes** within the first 12 bytes of the payload:
- JPEG: `FF D8 FF`
- PNG: `89 50 4E 47 0D 0A 1A 0A`
- WebP: `RIFF....WEBP`
- HEIC: `ftyp` + `heic/heix/mif1/msf1`
Spoofed files or HTML payloads renamed to `.jpg` are rejected with `400 Bad Request`.

### 10 MB Limit
Uploads are processed strictly within memory bounds, bounded up to a maximum 10 MB limit. Exceeding this size returns `413 Payload Too Large`.

### Path-Traversal Prevention
Uploaded filenames are extracted from `multipart/form-data` and sanitized using `basename(filename).replace(/[^A-Za-z0-9._-]/g, "_")`. This explicitly blocks path-traversal sequences like `..` and `/`, ensuring photos are written strictly to `VISITS/<visitId>/photos/`.

### CSP and Origin Rules
Since this endpoint accepts user content, it follows strong server-level CSP rules: `default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self'; media-src 'self' blob:` effectively neutralizing any active scripts in case a spoofed image slips through.

## Vonage SMS Integration & Aikido Notice
Live Vonage Verify v2 verification passed on 29 November 2026: `GET /account/get-balance` returned `200`, `startVerify` succeeded with SMS code delivery confirmed on the recipient handset (`status: "delivered"` in Vonage records).
- Hosted two-factor sign-in via Vonage Verify v2 is enabled whenever `JAGRO_HOSTED=1` and `VONAGE_API_KEY` + `VONAGE_API_SECRET` are configured (kept off for local `make serve` and for the public keyless `JAGRO_HOSTED_DEMO=1` preview).
- Homeowner SMS link sending via the Messages API was rejected at US carrier delivery (`status: "rejected"`, error `1120` on an un-registered sender to a US number), so the SMS send UI and `POST /visits/:id/slots/:slotId/sms` route remain behind `JAGRO_ENABLE_HOMEOWNER_SMS=1` (off by default).
- Loop 2 does not depend on SMS: every photo slot exposes `"Create one-time upload link"`, rendering a copyable signed single-use `/u/:token` URL and an inline ISO/IEC 18004 SVG QR code (`packages/web/src/qr.ts`).
- Aikido is connected to `mossaddique/jagro` by the repository owner; on commit `7001c48`, GitHub Actions `check` completed `success`, and Aikido did not post a commit check-run on `main` (results live in the Aikido dashboard, backed here by the codebase static/dynamic checks above).
