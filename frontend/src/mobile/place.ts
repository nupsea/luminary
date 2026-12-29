/** Where a reader is in a long document, and which of its sections are drawn (#656). */

/**
 * Just below the reader's pinned header: a section starting above it is the one being read. The
 * header ends near 84px with Android's 2.5rem floor and near 107px under an iPhone's 59px inset.
 */
export const READING_LINE = 120

/** A scroll lands on whole pixels, so a section scrolled to the line can sit up to a pixel below it. */
const ROUNDING = 1

/** Sections drawn at a time, and added when the reader nears either end of them. */
export const CHUNK = 20

/** The section being read, and how far into it the reading line is, from 0 to 1. */
export interface Place {
  sectionId: string
  fraction: number
}

export interface SectionBox {
  id: string
  top: number
  height: number
}

/** The place the reading line falls in, from the drawn sections' boxes in order. */
export function placeOf(boxes: SectionBox[]): Place | null {
  if (boxes.length === 0) return null
  let box = boxes[0]
  for (const b of boxes) {
    if (b.top > READING_LINE + ROUNDING) break
    box = b
  }
  const into = Math.max(0, READING_LINE - box.top)
  const fraction = box.height > 0 ? Math.min(1, Math.max(0, into / box.height)) : 0
  return { sectionId: box.id, fraction }
}

/** The place in the sections drawn under *root* that the reading line crosses now. */
export function placeOnScreen(root: ParentNode | null | undefined): Place | null {
  const boxes = [...(root?.querySelectorAll<HTMLElement>("[data-section-id]") ?? [])].map((el) => {
    const rect = el.getBoundingClientRect()
    return { id: el.dataset.sectionId!, top: rect.top, height: rect.height }
  })
  return placeOf(boxes)
}

/** How far to scroll so the reading line falls *fraction* into a section whose box is *box*. */
export function scrollFor(box: { top: number; height: number }, fraction: number): number {
  return box.top + fraction * box.height - READING_LINE
}

/** The sections drawn first: from the one being read, so its place opens without the rest. */
export function windowAt(index: number, count: number): { lo: number; hi: number } {
  const lo = Math.max(0, Math.min(index, count - 1))
  return { lo, hi: Math.min(count, lo + CHUNK) }
}
