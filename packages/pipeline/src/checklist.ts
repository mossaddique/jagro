/**
 * Checklist engine: walks a Reonic-shaped checklist in display order and decides which
 * elements are visible, given the parts answered so far.
 */
import type { Checklist, ConditionalAction, Item } from "./types.ts";

/** Item types a person or the pipeline fills. Everything else is display-only. */
export const FILLABLE = new Set(["Radio", "Checkbox", "Image", "Freetext", "Signature"]);

/** True when the element should be shown, given a lookup of filled parts. */
export function isVisible(action: ConditionalAction | undefined, partFilled: (itemId: string, partId: string) => boolean): boolean {
  if (!action) return true;
  const c = action.condition;
  const holds = partFilled(c.itemId, c.partId) === c.filled;
  return action.action === "show" ? holds : !holds;
}

/**
 * Visits every fillable item in display order. The callback answers the item and returns
 * the part ids it considers filled, so later conditions can depend on earlier answers.
 * Hidden and display-only items are skipped; the parts of a hidden item count as not filled.
 */
export function walk(
  checklist: Checklist,
  answer: (item: Item, path: string, blockName: string, segmentName: string) => string[],
): void {
  const filled = new Map<string, Set<string>>();
  const partFilled = (itemId: string, partId: string) => filled.get(itemId)?.has(partId) ?? false;
  for (const block of checklist.blocks ?? []) {
    if (!isVisible(block.conditionalAction, partFilled)) continue;
    for (const segment of block.segments ?? []) {
      if (!isVisible(segment.conditionalAction, partFilled)) continue;
      for (const item of segment.items ?? []) {
        if (!FILLABLE.has(item.type)) continue;
        if (!isVisible(item.conditionalAction, partFilled)) continue;
        filled.set(item.id, new Set(answer(item, `${block.name} / ${segment.name}`, block.name, segment.name)));
      }
    }
  }
}

/** The text a person sees for a part: `text` on choices, `title` on upload slots. */
export function partLabel(part: { text?: string; title?: string }): string {
  return (part.text ?? part.title ?? "").trim();
}
