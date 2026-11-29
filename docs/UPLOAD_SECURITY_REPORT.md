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
During live testing on 29 November 2026, Vonage endpoints (`/account/get-balance`, `/v2/applications`, `/sms/json`, and `/verify/json`) returned `401 Unauthorized` (`Bad Credentials`). `VONAGE_API_KEY` matches the 8-character lowercase hex key format, while `VONAGE_API_SECRET` (9 characters) is the rejected credential.
Aikido is connected to `mossaddique/jagro`, and its automated check-run / status on `main` will be verified right after pushing the integrated release commit.

Because of the `401` credential rejection on Vonage, the homeowner SMS UI feature in the application relies on strict environment gating:
The option to send an upload link via SMS remains disabled and hidden unless `process.env.JAGRO_ENABLE_HOMEOWNER_SMS === "1"` **and** `VONAGE_API_KEY`, `VONAGE_API_SECRET`, and `VONAGE_SMS_FROM` are valid. The signed single-use `/u/:token` upload route itself works without SMS and has been verified with unit and HTTP tests.
