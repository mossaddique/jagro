# Design system

The source of truth is three files: `design/tokens.css` (values), `design/components.css`
(every component) and this file (the rules). The workspace serves a living copy at
`/design`, drawn with the same two stylesheets, so the reference cannot drift from the
product. `docs/UX.md` says who uses each screen and why it is laid out as it is.
`brand/BRAND.md` holds the brand idea and `voice/VOICE.md` the words.

## Principles

1. **Evidence beside every answer.** A value never appears without the photo or the quoted
   sentence it came from, in the same row.
2. **Status is a word.** Filled, Missing, Conflict, Needs a person, High, Medium, Low. A
   tint and a border support the word; colour is never the only signal and there are no
   side stripes.
3. **The serious things first.** Lists are sorted by what can cost a second visit: high
   flags, then open answers. Nothing serious sits behind a tab.
4. **Every number is counted, and says out of what.** "3 of 7", never a bare percentage.
   No trend arrows, targets or comparisons the data cannot support.
5. **Light theme only.** High contrast on white, usable outdoors on a phone. No dark
   theme, no gradients, no glass.
6. **One yellow block per page.** Yellow marks the one thing that matters and holds the
   one action. Everything else is black on white.
7. **Close the loop.** The brand idea is "Don't leave anything open". The ring in the
   wordmark is the same ring that shows how much is still open.

## When the character shows up, and when it stays out

Jagro's character is a dry line and a ring. It is allowed in exactly these places.

| Place | What appears |
|---|---|
| Header | The wordmark |
| Overview, top | The band: one sentence, the primary action, the loop with its count |
| Visit page, "before you leave" | The band: "Not yet. 5 things are still open.", the loop, the to-do list |
| Visit page, nothing open | "Nothing left open. You can leave." and the van drawing |
| Empty and error states | One drawing, one sentence, one action. Six drawings in total |
| Landing page, deck, video cards | Wordmark, band, loop, the line "Don't leave anything open." |

It stays out here, with no exceptions.

| Place | Rule |
|---|---|
| A risk flag at any level | No loop, no drawing, no yellow, no wit. What was seen, why it matters, what to do, the source |
| The checklist table and the evidence | Plain. The evidence is the content |
| Error notices | What happened, that nothing was lost, what to do |
| Forms and corrections | Plain labels, plain buttons |
| Charts | The five chart marks only. The ring is not a chart mark and yellow is not a series |

If a flag and the band appear on one screen, the flag text is never placed inside the
band and the band never comments on the flag. The overview headline may count high flags
("3 of 7 visits carry a high flag") because that is a count, not a comment.

## Colour

| Token | Value | Use | Contrast |
|---|---|---|---|
| `--ink` | #141414 | Text | 18.4:1 on white |
| `--muted` | #56564f | Secondary text | 7.4:1 on white, 6.7:1 on surface |
| `--brand` | #141414 | Actions, links, focus ring | 18.4:1 on white |
| `--on-brand` | #ffffff | Text on a primary button | 18.4:1 |
| `--brand-hover` | #3a3a36 | Primary button on hover | white on it 11.4:1 |
| `--brand-tint` | #fff3b0 | Text selection | ink on it 16.4:1 |
| `--accent` | #ffd60a | The band, the to-do list, the ring segment | ink on it 13.0:1 |
| `--accent-deep` | #e3bc00 | The open part of the loop on yellow | decorative |
| `--ok` | #0b5d4b | Filled, Low, Ready to plan | 6.7:1 on its tint |
| `--signal` | #8a3d00 | Needs a person, Conflict, Medium, Needs review | 6.4:1 on its tint |
| `--danger` | #a3231c | Missing, High, High flag | 6.5:1 on its tint |
| `--surface` | #f4f4f1 | Panels, notes | ink on it 16.7:1 |
| `--line` | #d9d9d2 | Dividers | decorative |
| `--line-strong` | #76766e | Control borders | 4.6:1 on white |

`--brand` is black on purpose. Yellow cannot carry text (1.4:1 on white), so every link,
button label and focus ring is ink, and yellow is only a fill behind ink or a detail
inside a black shape. `--signal` moved from amber to a clear orange-brown so that a
"Medium" chip can never be mistaken for the brand yellow.

No purple anywhere. No raw colour outside `tokens.css`. Every pair is computed in
`design/CONTRAST.md` by `tools/check_design.py`; run it after any colour change.

### Chart marks

| Token | Value | Means |
|---|---|---|
| `--mark-filled` | #1f9d7a | Filled |
| `--mark-person` | #c7780f | Needs a person |
| `--mark-conflict` | #244a9c | Conflict |
| `--mark-missing` | #d6453d | Missing |
| `--mark-count` | #141414 | Any single-series count |

`--mark-conflict` is darker than before. The old blue and the green sat too close for
people with tritan colour vision (distance 8 where 12 is the floor); the new pair is 24.
All six pairs pass under protan, deutan and tritan simulation, and every mark is at least
3:1 on white. They are for marks only. Text beside a chart uses the text tokens.

## Type

Two versions. You choose one; nothing else changes.

| Version | How | Notes |
|---|---|---|
| A. Device fonts | The default. `--font` is the system stack | No font file, nothing to host |
| B. Outfit | `<html data-type="outfit">` | Outfit, SIL Open Font License 1.1. One variable file, 38 KB, in `design/fonts/` with its licence. Self-hosted, no outside request |

The logo is outlines and does not depend on the choice. Character comes from weight and
size: titles at weight 800 with tight leading, body at 400. Sentence case. Body lines
under 75 characters. Tabular figures for counts and times. Letter-spacing stays between
-0.04em and 0.

| Role | Size | Weight |
|---|---|---|
| Band headline (`.hero h1`) | `--size-display`, 2.25 to 4.5rem | 800 |
| Page title (h1) | 1.75 to 2.5rem | 800 |
| Section heading (h2) | 1.625rem | 800 |
| Body | `--size-body`, 17px | 400 |
| Small, tables | `--size-small`, 15px | 400, 700 for row headers |
| Stat figure | 2.875rem, 2.25rem on a phone | 800 |

## Space, radius, depth

Spacing uses `--space-1` to `--space-5` (8, 16, 24, 40, 72px). Radius by role: a full pill
on buttons and status chips (`--radius-button`), 12px on inputs, thumbnails and notes
(`--radius-control`), 16px on panels (`--radius-panel`), 7px on the ends of a bar. One
shadow, `--shadow-raised`, used only on the hover tooltip. Everything else is flat.

## Components

Each is shown live at `/design`.

| Component | Class | Rule |
|---|---|---|
| Wordmark | `svg.wordmark` in `a.brand` | Inline SVG, coloured by tokens. Never text set in a font |
| Band | `.band` | The one yellow block. Bleeds to the window edge. One sentence, one action |
| Hero | `.hero` inside `.band` | Headline and action on the left, the loop on the right, stacked on a phone |
| Loop | `.loop` with `svg.ring` | Filled out of total. The count in words is always beside it. `aria-label` on the SVG repeats it |
| Primary button | `button.primary`, `a.button.primary` | Black pill, 48px tall, named by its result. One per page |
| Secondary button | `button`, `a.button` | White pill, black border |
| Disabled button | `button[disabled]` | Always next to a sentence saying why |
| Status chip | `.state.ok`, `.mild`, `.severe`, `.seen` | The word first. Never colour alone |
| Filter bar | `.filter-bar` | Date range filter form for queues and lists |
| Slot card | `.slot-card`, `.slots-grid` | Photo slots grouped by item and part with move controls |
| Guided capture | `.capture-panel`, `.capture-steps` | Step-by-step phone photo intake with plain retake notices and slot status |
| Evidence line | `.ev` | A thumbnail that opens the photo, or the quoted words with the time |
| Error notice | `.notice` | What happened, that nothing was lost, what to do |
| Plain note | `.note` | A state that is not an error: models switched off, offline |
| Panel | `.panel` | One group of controls. Never nested |
| To-do list | `.todo.panel` | Yellow, with one white row per item: Photo, Ask or Check, then the item |
| Table | `table` inside `.scroll` | For anything compared across rows. Scrolls inside its own box on a phone |
| Stat row | `.tiles` and `.tile` | A count, a plain label, and what it is out of. A ruled row, not cards |
| Status bar | `.stack` | One bar per visit: Filled, Needs a person, Conflict, Missing, in that fixed order, 2px gaps, a legend above, counts in the row and on hover |
| Bar list | `.bars` | One series in `--mark-count`, the value written at the end of every row |
| Tooltip | `#tip` | Repeats what is already written in the row. Never the only place a number lives |
| Drawn state | `.empty` with `svg.illus` | One drawing, one sentence, one action |
| Slide | `.slide`, `.slide.yellow` | 16:9, for the deck |
| Focus ring | `:focus-visible` | 3px ink outline, 2px offset, on every control |

## Drawings

Six, in `brand/illustrations/`, also inline in the design system page. One style: 6px
black line, round ends, one yellow detail at most, each built around the ring. They are
drawn with the token classes (`.i-line`, `.i-accent`, `.w-ring`), so they follow
`tokens.css`.

| File | Shown when |
|---|---|
| `no-visits.svg` | The workspace has no visits |
| `nothing-open.svg` | A visit has nothing left open |
| `blurred-photo.svg` | A photo was unusable and nothing else is wrong on that upload |
| `conflict.svg` | At the top of "Needs your attention" when at least one answer is in conflict |
| `models-off.svg` | A visit is not filled yet and the models are switched off |
| `not-found.svg` | 404 |

Never next to a flag, and never more than one drawing on a screen.

## Motion

Controls change state in 120ms. The product has no other motion. The landing page has
one authored animation: the loop draws to its real value once, on load. Everything is off
under `prefers-reduced-motion`.

## States every screen handles

| State | What the person sees |
|---|---|
| Empty | The drawing, one sentence and the one action that fixes it |
| Models off | A plain note at the top with the reason, and that saved results still open |
| Failed run | An error notice: what failed, that the files are saved, what to try |
| Refused upload | The file name, why, and that nothing was saved |
| Low confidence | "Needs a person" with the proposed value kept and the reason |
| Conflict | "Conflict", the proposed value, and every source |
| Nothing open | "Nothing left open. You can leave." |

## Access

Everything works by keyboard. Targets are at least 44px and form text at least 16px. No
sideways page scroll at 390px. Charts and the loop carry an `aria-label` with the same
counts, and the same numbers are written next to them.

## What this system does not have

A dark theme, icons (words do the job), mascots, eyes or lenses, and any animation in the
workspace. Add none of them without the owner.

## Never

Dark themes, serif editorial looks, gradients, glass, purple, emoji or symbols as icons,
arrows on buttons, labels stacked above headings, grids of identical icon cards, a heading
word in another colour, yellow text, yellow as a status, wit on a flag, mock-ups presented
as real screens, invented numbers, pie charts, two scales on one chart.
