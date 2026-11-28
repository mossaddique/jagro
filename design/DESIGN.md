# Design system

The source of truth is three files: `design/tokens.css` (values), `design/components.css`
(every component) and this file (the rules). The workspace serves a living copy at
`/design`, drawn with the same two stylesheets, so the reference cannot drift from the
product. `docs/UX.md` says who uses each screen and why it is laid out as it is.

## Principles

1. **Evidence beside every answer.** A value never appears without the photo or the quoted
   sentence it came from, in the same row.
2. **Status is a word.** Filled, Missing, Conflict, Needs a person. A tint and a border
   support the word; colour is never the only signal and there are no side stripes.
3. **The serious things first.** Lists are sorted by what can cost a second visit: high
   flags, then open answers. Nothing serious sits behind a tab.
4. **Every number is counted, and says out of what.** "3 of 7", never a bare percentage.
   No trend arrows, targets or comparisons the data cannot support.
5. **Light theme only.** High contrast on white, usable outdoors on a phone. No dark
   theme, no gradients, no glass.
6. **Quiet tool.** One primary action per page, familiar controls, no motion except a
   120ms state change on controls.

## Colour

| Token | Value | Use | Contrast on white |
|---|---|---|---|
| `--ink` | #14201c | Text | 16.8:1 |
| `--muted` | #48574f | Secondary text | 7.6:1 |
| `--brand` | #0b5d4b | Actions, links, Filled | 7.8:1 |
| `--signal` | #9a4a06 | Needs a person, Conflict, Medium | 6.3:1 |
| `--danger` | #a3231c | Missing, High | 7.5:1 |
| `--surface` | #eef3f1 | Panels | ink on it 14.9:1 |
| `--line` | #c9d3cf | Dividers | decorative |
| `--line-strong` | #6f8079 | Control borders | graphics only |

The tints (`--brand-tint`, `--signal-tint`, `--danger-tint`) are backgrounds for state
chips; their text keeps at least 5.6:1. No purple anywhere. No raw colour outside
`tokens.css`.

### Chart marks

| Token | Value | Means |
|---|---|---|
| `--mark-filled` | #1f9d7a | Filled |
| `--mark-person` | #c7780f | Needs a person |
| `--mark-conflict` | #2f73c9 | In conflict |
| `--mark-missing` | #d6453d | Missing |
| `--mark-count` | #47617a | Any single-series count |

The four status marks were checked by script, in this order, for lightness band, chroma,
separation under protan, deutan and tritan vision, and 3:1 contrast on white. All pass.
They are for marks only. Text beside a chart uses the text tokens.

## Type

Device fonts only (`--font`); no font files. Jagro has no typeface of its own, so
character comes from weight and size: titles at weight 800 with tight leading, body at
400. Sentence case. Body lines under 75 characters. Tabular figures for counts and times.

| Role | Size | Weight |
|---|---|---|
| Page title (h1) | `--size-h2`, 1.5 to 2.25rem | 800 |
| Section heading (h2) | 1.375rem | 700 |
| Body | `--size-body`, 17px | 400 |
| Small, tables | `--size-small`, 15px | 400, 600 for row headers |
| Stat figure | 2.5rem, 2rem on a phone | 800 |

## Space, radius, depth

Spacing uses `--space-1` to `--space-5` (8, 16, 24, 40, 72px) and nothing in between.
Radius by role: 10px on controls, 16px on panels and tiles, a full pill on status chips,
4px on the data end of a bar. One shadow, `--shadow-raised`, used only on the hover
tooltip. Tiles and tables are flat with a 1px line.

## Components

Each is shown live at `/design`.

| Component | Class | Rule |
|---|---|---|
| Primary button | `button.primary` | Brand fill, 44px tall at least, named by its result. One per page |
| Secondary button | `button`, `a.button` | White fill, strong border |
| Disabled button | `button[disabled]` | Always next to a sentence saying why |
| Status chip | `.state.ok`, `.mild`, `.severe` | The word first. Never colour alone |
| Evidence line | `.ev` | A thumbnail that opens the photo, or the quoted words with the time |
| Notice | `.notice` | What happened, that nothing was lost, what to do |
| Panel | `.panel` | One group of controls. Never nested |
| To-do list | `.todo` | The consultant's list: Photo, Ask or Check, then the item |
| Table | `table` inside `.scroll` | For anything compared across rows. Scrolls inside its own box on a phone |
| Stat tile | `.tile` | A count, a plain label, and what it is out of |
| Status bar | `.stack` | One bar per visit: Filled, Needs a person, In conflict, Missing, in that fixed order, 2px gaps, a legend above, counts in the row and on hover |
| Bar list | `.bars` | One series in `--mark-count`, 16px thick, the value written at the end of every row |
| Tooltip | `#tip` | Repeats what is already written in the row. Never the only place a number lives |
| Focus ring | `:focus-visible` | 3px brand outline, 2px offset, on every control |

## States every screen handles

| State | What the person sees |
|---|---|
| Empty | One sentence and the one action that fixes it ("No visits yet. Start one") |
| Models off | The reason in plain words at the top, and that saved results still open |
| Failed run | A notice: what failed, that the files are saved, what to try |
| Refused upload | The file name, why, and that nothing was saved |
| Low confidence | "Needs a person" with the proposed value kept and the reason |
| Conflict | "Conflict", the proposed value, and every source |

## Words

Plain words, second person, short sentences. Buttons keep one name through a flow
("Fill checklist", "Save answer"). Flags say what was seen, why it matters, and what to do.
No em dashes, arrows or emoji. `bash scripts/check_copy.sh` enforces the mechanical part.

## Access

Everything works by keyboard. Targets are at least 44px and form text at least 16px. No
sideways page scroll at 390px. Charts carry an `aria-label` with the same counts, and the
same numbers are in the table next to them.

## What this system does not have

A dark theme (decided against), icons (words do the job), a custom typeface (none
approved), and animation. Add none of them without the owner.

## Never

Dark themes, serif editorial looks, gradients, emoji or symbols as icons, arrows on
buttons, labels stacked above headings, grids of identical icon cards, a heading word in
another colour, mock-ups presented as real screens, invented numbers, pie charts, two
scales on one chart.
