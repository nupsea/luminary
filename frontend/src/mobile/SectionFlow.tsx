import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { hasAuthoredHeading } from "@/components/reader/sectionTitle"
import { cn } from "@/lib/utils"

import type { SectionText } from "./cache"
import { withLocalImages } from "./images"
import { CHUNK, type Place, placeOf, scrollFor, windowAt } from "./place"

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
  imageUrls,
  goto,
  onPlace,
}: {
  documentId: string
  sections: SectionText[]
  imageUrls: Map<string, string>
  goto: Goto | null
  onPlace: (place: Place) => void
}) {
  const indexOf = (id: string) => Math.max(0, sections.findIndex((s) => s.section_id === id))
  const [range, setRange] = useState(() => windowAt(goto ? indexOf(goto.place.sectionId) : 0, sections.length))
  const root = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(goto)
  const reached = useRef<Goto | null>(null)
  const anchor = useRef<{ id: string; top: number } | null>(null)

  const element = (id: string) => root.current?.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(id)}"]`)

  // A new goto draws the window around its section when it is not drawn yet.
  if (goto !== seen) {
    setSeen(goto)
    const i = goto ? indexOf(goto.place.sectionId) : -1
    if (goto && (i < range.lo || i >= range.hi)) setRange(windowAt(i, sections.length))
  }

  useLayoutEffect(() => {
    const el = seen && reached.current !== seen && element(seen.place.sectionId)
    if (seen && el) {
      reached.current = seen
      anchor.current = null
      window.scrollTo(0, window.scrollY + scrollFor(el.getBoundingClientRect(), seen.place.fraction))
      return
    }
    const held = anchor.current
    const moved = held && element(held.id)
    if (held && moved) {
      anchor.current = null
      window.scrollBy(0, moved.getBoundingClientRect().top - held.top)
    }
  })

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
        const boxes = [...(root.current?.querySelectorAll<HTMLElement>("[data-section-id]") ?? [])].map((el) => {
          const rect = el.getBoundingClientRect()
          return { id: el.dataset.sectionId!, top: rect.top, height: rect.height }
        })
        const place = placeOf(boxes)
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
            <h3 className={cn("font-semibold text-ink-1", section.level <= 1 ? "text-h3" : "text-title")}>
              {section.heading}
            </h3>
          )}
          <MarkdownRenderer documentId={documentId} bracketMath={false}>
            {withLocalImages(section.content, documentId, imageUrls)}
          </MarkdownRenderer>
        </section>
      ))}
      <div ref={bottom} aria-hidden />
    </div>
  )
}
