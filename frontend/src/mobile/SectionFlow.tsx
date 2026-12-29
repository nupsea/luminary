import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { hasAuthoredHeading } from "@/components/reader/sectionTitle"
import { type DocumentFigure, figurePath, figuresBySection } from "@/lib/sectionFigures"

import type { SectionText } from "./cache"
import { imagePathsIn, withLocalImages } from "./images"
import { CHUNK, type Place, placeOnScreen, scrollFor, windowAt } from "./place"

/** Draw more before the reader reaches the end of what is drawn. */
const AHEAD = "1200px 0px"
const SETTLE_MS = 400

/** A request to show a place; `n` makes a second request for the same place a new one. */
export interface Goto {
  place: Place
  n: number
}

/**
 * A document's sections, drawn a chunk at a time from the place being read (#656), so a long
 * book's first screen does not wait for every section to render. Sections above are drawn as
 * the reader scrolls up, with the scroll held still so the text does not jump.
 */
export function SectionFlow({
  documentId,
  sections,
  figures,
  imageUrls,
  onImagesDrawn,
  goto,
  onPlace,
}: {
  documentId: string
  sections: SectionText[]
  /** The document's figures, drawn under their sections as the desktop reader draws them. */
  figures?: DocumentFigure[]
  imageUrls: Map<string, string>
  /** The server paths of the images the drawn sections show, text and figures, as they change. */
  onImagesDrawn?: (paths: string[]) => void
  goto: Goto | null
  onPlace: (place: Place) => void
}) {
  const placed = useMemo(() => figuresBySection(sections, figures ?? []), [sections, figures])
  const indexOf = (id: string) => Math.max(0, sections.findIndex((s) => s.section_id === id))
  const [range, setRange] = useState(() => windowAt(goto ? indexOf(goto.place.sectionId) : 0, sections.length))
  const drawnImages = useMemo(() => {
    const drawn = sections.slice(range.lo, range.hi)
    const paths = imagePathsIn(
      drawn.map((s) => s.content),
      documentId,
    )
    for (const section of drawn) for (const figure of placed.get(section.section_id) ?? []) paths.add(figurePath(figure))
    return [...paths].sort().join("\n")
  }, [sections, range.lo, range.hi, documentId, placed])
  useEffect(() => {
    onImagesDrawn?.(drawnImages ? drawnImages.split("\n") : [])
  }, [drawnImages, onImagesDrawn])
  const root = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(goto)
  const reached = useRef<Goto | null>(null)
  const anchor = useRef<{ id: string; top: number } | null>(null)
  // The place a goto reached, kept on the reading line until the reader moves the page: the
  // text around it is still growing then, as images load and sections are drawn above it.
  const held = useRef<Place | null>(null)

  const element = (id: string) => sectionIn(root.current, id)
  const align = (place: Place) => alignTo(root.current, place)

  // A new goto draws the window around its section when it is not drawn yet.
  if (goto !== seen) {
    setSeen(goto)
    const i = goto ? indexOf(goto.place.sectionId) : -1
    if (goto && (i < range.lo || i >= range.hi)) setRange(windowAt(i, sections.length))
  }

  useLayoutEffect(() => {
    if (seen && reached.current !== seen && align(seen.place)) {
      reached.current = seen
      held.current = seen.place
      anchor.current = null
      return
    }
    if (held.current) {
      anchor.current = null
      align(held.current)
      return
    }
    const kept = anchor.current
    const moved = kept && element(kept.id)
    if (kept && moved) {
      anchor.current = null
      window.scrollBy(0, moved.getBoundingClientRect().top - kept.top)
    }
  })

  // An image above the place that loads after the jump would push the place down the page.
  useEffect(() => {
    const box = root.current
    if (!box) return
    const observer = new ResizeObserver(() => {
      if (held.current) alignTo(box, held.current)
    })
    observer.observe(box)
    const release = () => {
      held.current = null
    }
    const input = ["touchstart", "wheel", "keydown", "mousedown"] as const
    for (const kind of input) window.addEventListener(kind, release, { passive: true })
    return () => {
      observer.disconnect()
      for (const kind of input) window.removeEventListener(kind, release)
    }
  }, [])

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          if (entry.target === bottom.current) {
            setRange((r) => (r.hi < sections.length ? { ...r, hi: Math.min(sections.length, r.hi + CHUNK) } : r))
          } else if (entry.target === top.current) {
            const first = root.current?.querySelector<HTMLElement>("[data-section-id]")
            setRange((r) => {
              if (r.lo === 0) return r
              if (first) anchor.current = { id: first.dataset.sectionId!, top: first.getBoundingClientRect().top }
              return { ...r, lo: Math.max(0, r.lo - CHUNK) }
            })
          }
        }
      },
      { rootMargin: AHEAD },
    )
    if (top.current) observer.observe(top.current)
    if (bottom.current) observer.observe(bottom.current)
    return () => observer.disconnect()
  }, [range, sections.length])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const place = placeOnScreen(root.current)
        if (place) onPlace(place)
      }, SETTLE_MS)
    }
    window.addEventListener("scroll", settle, { passive: true })
    return () => {
      clearTimeout(timer)
      window.removeEventListener("scroll", settle)
    }
  }, [onPlace])

  return (
    <div ref={root} className="flex flex-col gap-4">
      <div ref={top} aria-hidden />
      {sections.slice(range.lo, range.hi).map((section) => (
        <section key={section.section_id} data-section-id={section.section_id} className="flex flex-col gap-2">
          {hasAuthoredHeading(section) && (
            <h3 className={section.level <= 1 ? "lum-phone-h1" : "lum-phone-h2"}>
              {section.heading}
            </h3>
          )}
          <MarkdownRenderer documentId={documentId} bracketMath={false}>
            {withLocalImages(section.content, documentId, imageUrls)}
          </MarkdownRenderer>
          <SectionFigures figures={placed.get(section.section_id)} imageUrls={imageUrls} />
        </section>
      ))}
      <div ref={bottom} aria-hidden />
    </div>
  )
}

function sectionIn(root: HTMLElement | null, id: string): HTMLElement | null | undefined {
  return root?.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(id)}"]`)
}

/** Scrolls *place* to the reading line; false when its section is not drawn. */
function alignTo(root: HTMLElement | null, place: Place): boolean {
  const el = sectionIn(root, place.sectionId)
  if (el) window.scrollTo(0, window.scrollY + scrollFor(el.getBoundingClientRect(), place.fraction))
  return !!el
}

/**
 * A section's figures, from the phone's copies. One not saved yet is left out, as an image in
 * the text shows only its alt text: the reader has already said the copy is incomplete.
 */
function SectionFigures({ figures, imageUrls }: { figures?: DocumentFigure[]; imageUrls: Map<string, string> }) {
  const shown = (figures ?? []).flatMap((figure) => {
    const url = imageUrls.get(figurePath(figure))
    return url ? [{ figure, url }] : []
  })
  if (shown.length === 0) return null
  return (
    <div className="flex flex-col gap-4">
      {shown.map(({ figure, url }) => (
        <figure key={figure.id} className="flex flex-col gap-1">
          <img
            src={url}
            alt={figure.description || "Figure from this document"}
            loading="lazy"
            className="mx-auto h-auto max-w-full rounded"
          />
          {figure.description && <figcaption className="text-caption text-ink-3">{figure.description}</figcaption>}
        </figure>
      ))}
    </div>
  )
}
