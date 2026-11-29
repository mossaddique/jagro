# Branch Notes: feat/homeowner-chat

Builder: Phase 2 Builder C1 (`feat/homeowner-chat`)
Slice: Homeowner Conversation Engine + SMS and WhatsApp Provider

## Summary

This slice implements the unified outbound SMS and WhatsApp messaging adapter and the stateful multi-turn guided homeowner exchange engine for Jagro.

Zero external npm dependencies were introduced. Node built-in modules (`node:fs`, `node:path`, `node:crypto`, `node:http`, `node:test`, `node:assert`) are used exclusively.

## Exported Functions and Contracts

### 1. Unified Outbound Messaging (`packages/providers/src/messaging.ts`)

- `sendHomeownerMessage(opts: SendHomeownerMessageOptions): Promise<SendHomeownerMessageResult>`
  - Channel: `"sms"` or `"whatsapp"`
  - Outbound payload: Supports Vonage Messages API (`POST https://api.nexmo.com/v1/messages`) for both SMS (`from: VONAGE_SMS_FROM || "Jagro"`) and WhatsApp (`channel: "whatsapp", message_type: "text", from: VONAGE_WHATSAPP_FROM || "Jagro"`) when `JAGRO_ENABLE_HOMEOWNER_MESSAGING=1` and `VONAGE_API_KEY` plus `VONAGE_API_SECRET` are set.
  - Zero-key Mock Mode: When `JAGRO_ENABLE_HOMEOWNER_MESSAGING` is unset or offline, operates deterministically in `mock` mode (`ok: true, provider: "mock"`), returning the message and recording to `mockOutbox`.
- `homeownerMessagingStatus(opts?: { offline?: boolean }): { enabled: boolean; provider: "vonage" | "mock"; reason: string }`
  - Inspects environment variables to report whether Vonage or Mock mode is active.
- `mockOutbox` and `clearMockOutbox()`
  - Outbox buffer to inspect sent messages during unit tests and local operation.

### 2. Homeowner Conversation Engine (`packages/pipeline/src/homeowner-chat.ts`)

- `collectHomeownerQuestions(filled: FilledChecklist, checklistSource?: Checklist | string): HomeownerQuestion[]`
  - Scans open checklist items (`status !== "filled"`).
  - Filters out internal paperwork (power of attorney, financing, date of birth, photo quality check).
  - Selects homeowner-photographable `Image` slots (meter cabinet, boiler nameplate, attic space, electricity bill, heat pump location).
  - Selects homeowner questions: ownership, listed building status, project timing, hot water supply, existing systems.
  - Orders questions sensibly (legal ownership and heritage constraints first, then existing systems, followed by photo slots).
  - Caps output at a maximum of 8 questions.
- `startHomeownerChat(opts: { visitDir: string; visitId?: string; filled: FilledChecklist; channel: "sms" | "whatsapp" | "web"; phone?: string; token?: string }): Promise<{ session: HomeownerChatSession; outboundMessage: string }>`
  - Initializes `HomeownerChatSession` persisted to `<visitDir>/homeowner-chat.json`.
  - Sets `currentIndex: 0`, `status: "active"` (or `"done"` if 0 items open).
  - Generates initial outbound prompt in plain English (`1 of N`).
  - Sends initial message via `sendHomeownerMessage` if phone number is provided.
- `handleHomeownerTextReply(opts: { visitDir: string; filled: FilledChecklist; text: string }): Promise<{ session: HomeownerChatSession; accepted: boolean; outboundMessage: string; error?: string }>`
  - Validates user input against current step:
    - Number choice (`"1"`, `"2"`), exact text match, or fuzzy keywords for Radio and Checkbox options.
    - Free-text input for note fields.
  - Invalid input triggers a polite retry prompt without advancing the step counter.
  - Valid input marks step answered, sets `filled.overrides[itemId]`, assigns `{ type: "human", ref: "homeowner-chat" }` evidence, saves `<visitDir>/filled.json`, advances `currentIndex`, and returns the next prompt or completion notice.
- `handleHomeownerPhotoReply(opts: { visitDir: string; filled: FilledChecklist; filename: string; bytes: Buffer; qualityIssue?: "blurred" | "dark" | null }): Promise<{ session: HomeownerChatSession; accepted: boolean; outboundMessage: string; error?: string }>`
  - Validates magic bytes (JPEG, PNG, WebP, HEIC).
  - Rejects files larger than 10 MB.
  - Quality checks: if `qualityIssue` is `"blurred"` or `"dark"`, issues up to 2 retake requests with a clear reason; accepts on retry or 3rd attempt.
  - On acceptance: writes photo to `<visitDir>/photos/`, records `slotOverrides`, updates item status to filled with `{ type: "photo", ref: filename }` and `{ type: "human", ref: "homeowner-chat" }`, saves `<visitDir>/filled.json`, advances step, and returns next prompt or completion notice.
- `checkMagicBytes(buffer: Buffer, filename: string): boolean`
  - Header inspection for JPEG, PNG, WebP, and HEIC file formats.
- `loadHomeownerChat(visitDir: string): HomeownerChatSession | null` and `saveHomeownerChat(visitDir: string, session: HomeownerChatSession): void`
  - Session serialization to `<visitDir>/homeowner-chat.json`.

## Testing

Run unit tests:
```bash
node --test tests/homeowner-chat-engine.test.ts
```

All 10 unit tests pass:
1. Deterministic mock mode when keys are missing or offline.
2. Sends SMS payload through Vonage Messages API when configured.
3. Sends WhatsApp payload through Vonage Messages API when configured.
4. Handles upstream Vonage failure gracefully.
5. Accepts valid JPEG, PNG, WebP, and HEIC signatures.
6. Rejects corrupt or tampered files.
7. Identifies missing homeowner items, prioritizes questions, and caps at max 8 items.
8. Returns empty question list when all items are filled.
9. Handles empty questions gracefully with immediate completion.
10. Runs complete multi-turn flow: Radio to Checkbox to Freetext to Photo with retake to Completion.

Run copy and design checks:
```bash
bash scripts/check_copy.sh
```
All checks pass with zero banned characters, zero hype phrases, and clean design tokens.
