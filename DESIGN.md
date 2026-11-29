# Design and Brand System

The source of truth for all visual presentation, components, and voice across Jagro.

## 1. Principles and Rules

- Don't leave anything open. Jagro stays awake through the site visit so that nothing stays open.
- Evidence beside every answer. A value never appears without the photo thumbnail or quoted sentence that produced it.
- Status is a word. Filled, Missing, Conflict, Needs human, High, Medium, Low. Color only supports the word; color is never the only signal.
- Light-only palette. Paper (#ffffff), surface (#f4f4f1), ink (#141414), and yellow accent (#ffd60a). No dark mode.
- Yellow rule. Yellow is only ever a background fill behind the primary focus of a screen, or an accent inside a black shape. Yellow is never used for text and never indicates status.
- One name for one thing, everywhere. Use identical terms across code, UI labels, logs, and docs.
- Accessible contrast. All body text pairs maintain at least 4.5:1 contrast ratio. Graphical marks maintain at least 3:1. Color vision deficiency separation (Delta E) exceeds 12 for all status indicators.

## 2. Six Screen States

Every screen in Jagro must cleanly handle these six core states:

1. Empty: Shows an original line drawing, one explanatory sentence, and one clear action button to get started.
2. Loading: Displays explicit item-level or page-level loading indicators with exact stage descriptions.
3. Error: Displays a plain error notice stating what failed, confirming existing files are safe on disk, and providing the exact recovery step.
4. Offline: Shows a persistent offline banner confirming local saved results remain fully readable and operable without network connectivity.
5. Partial: Renders current answers alongside the Still open summary and progress counter (e.g. 29 of 55 filled).
6. Done: Displays a clear confirmation: Nothing left open. You can leave.

## 3. Keyboard Navigation and Screen Reader Rules

- Every action, filter, and tab is accessible via standard keyboard navigation (Tab, Enter, Space, Escape).
- Minimum touch target size is 44px by 44px. Form input font size is at least 16px to prevent mobile zooming.
- Interactive controls provide clear focus rings using line-strong (#76766e).
- Charts, meters, and progress loops include aria-label attributes containing exact counts matching the surrounding text.

## 4. Copy and Voice Guidelines

- Direct, calm, and exact. Second-person framing (you, your visit), facts first, zero fluff.
- Strict typography rules: No em dashes, en dashes, Unicode arrows, or emoji anywhere in customer-facing text.
- No hype or marketing clichés: Words such as seamless, cutting-edge, revolutionizing, game-changing, or elevate are forbidden.
- Verified by check_copy.sh: The script bash scripts/check_copy.sh enforces these rules automatically in CI and pre-commit checks.
