/**
 * Which of a document's extracted figures (the images table) belong under which section. The
 * desktop reader and the phone place them the same way, so a figure is under the same section
 * on both.
 */

import { apiGet } from "@/lib/apiClient"
import type { components } from "@/types/api"

export type DocumentFigure = components["schemas"]["ImageItem"]

/** The fields of a section the matching reads. */
export interface FigureSection {
  section_id: string
  page_start?: number | null
  page_end?: number | null
  content?: string | null
}

/** The API path of a figure's bytes. */
export const figurePath = (figure: Pick<DocumentFigure, "id">): string => `/images/${figure.id}/raw`

// The server's largest page is whatever is asked for; this keeps one response a size a phone
// parses without a pause.
const FIGURE_PAGE = 200

/**
 * Every figure of a document. GET /documents/{id}/images comes a page at a time (20 by default),
 * and a book has hundreds: one request showed DDIA 20 of its 104.
 */
export async function fetchDocumentFigures(documentId: string): Promise<DocumentFigure[]> {
  const figures: DocumentFigure[] = []
  for (let page = 1; ; page++) {
    const res = await apiGet<{ items: DocumentFigure[]; total: number }>(
      `/documents/${encodeURIComponent(documentId)}/images`,
      { page, page_size: FIGURE_PAGE },
    )
    figures.push(...res.items)
    if (res.items.length < FIGURE_PAGE || figures.length >= res.total) return figures
  }
}

// ImageModel.page is the 0-based pymupdf page index, while SectionModel.page_start
// is 1-based. Without this the figures land a page off, in the wrong section.
const figureDisplayPage = (figure: DocumentFigure) => figure.page + 1

function figuresForSection(section: FigureSection, figures: DocumentFigure[]): DocumentFigure[] {
  // 1. Direct section binding (works for EPUBs, web articles, notes, any non-paginated format)
  const bySection = figures.filter((f) => f.section_id && f.section_id === section.section_id)
  if (bySection.length > 0) return bySection

  // 2. Paginated formats (e.g. PDF) with page_start
  if (section.page_start) {
    const start = section.page_start
    const end = section.page_end || start
    return figures.filter((f) => {
      const page = figureDisplayPage(f)
      return page >= start && page <= end
    })
  }

  // 3. Match image filename or figure reference in section body if present (e.g. web articles)
  if (section.content) {
    const content = section.content.toLowerCase()
    return figures.filter((f) => {
      const filename = f.path.split("/").pop()?.toLowerCase()
      if (filename && content.includes(filename)) return true
      if (f.description && f.description.length > 15) {
        const snippet = f.description.slice(0, 40).toLowerCase()
        if (content.includes(snippet)) return true
      }
      return false
    })
  }

  return []
}

// An image the text itself draws, in either form the server writes.
const TEXT_IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)/gi

const fileName = (path: string) => path.split(/[/\\]/).pop()!.toLowerCase()

/** The file names of the images *sections* draw in their text. */
function drawnInText(sections: FigureSection[]): Set<string> {
  const names = new Set<string>()
  for (const section of sections) {
    for (const m of (section.content ?? "").matchAll(TEXT_IMAGE)) names.add(fileName(m[1] ?? m[2]))
  }
  return names
}

/**
 * Each section's figures, in section order; a figure two sections could claim goes under the
 * first. One the text already draws is left out: an article's or a book's figures are mostly
 * its own inline images, and were drawn twice.
 */
export function figuresBySection(
  sections: FigureSection[],
  figures: DocumentFigure[],
): Map<string, DocumentFigure[]> {
  const map = new Map<string, DocumentFigure[]>()
  if (figures.length === 0) return map
  const inline = drawnInText(sections)
  const claimed = new Set<string>(figures.filter((f) => inline.has(fileName(f.path))).map((f) => f.id))
  for (const section of sections) {
    const matched = figuresForSection(section, figures).filter((f) => !claimed.has(f.id))
    if (matched.length) {
      matched.forEach((f) => claimed.add(f.id))
      map.set(section.section_id, matched)
    }
  }
  return map
}
