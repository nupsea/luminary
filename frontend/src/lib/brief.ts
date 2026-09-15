import { formatLocus, locusOf } from "@/lib/citation/locus"
import type { SourceCitation } from "@/lib/citationUtils"
import type { components } from "@/types/api"

export type Brief = components["schemas"]["Brief"]
export type BriefClaim = components["schemas"]["BriefClaim"]

/**
 * A claim in the shape the reader's citation machinery takes, so revealing its
 * passage is the same code path as a chip in a docked conversation. The excerpt
 * is what gets marked; its elision dots are not words the passage contains.
 */
export function claimToCitation(
  claim: BriefClaim,
  documentId: string,
  documentTitle: string,
): SourceCitation {
  return {
    chunk_id: claim.chunk_id,
    document_id: documentId,
    document_title: documentTitle,
    section_id: claim.section_id ?? null,
    section_heading: claim.section_heading,
    pdf_page_number: claim.pdf_page_number ?? null,
    pdf_page_label: claim.pdf_page_label ?? null,
    section_preview_snippet: claim.excerpt.replace(/^\.\.\.\s*/, "").replace(/\s*\.\.\.$/, ""),
    start_time: claim.start_time ?? null,
  }
}

/**
 * The excerpt as the reading pane renders it, for display only.
 *
 * A chunk stores the source's Markdown, so the stored excerpt carries
 * `[marimo notebook](https://...)` and `*inside*` where the page beside it shows
 * words. Only syntax is removed, never a word: `stripMarkdown` is not used because
 * it deletes inline code outright and reads `read_text_file` as italics, and a
 * quote with words taken out no longer says what its passage says. The stored
 * excerpt stays verbatim; the grounding checks read that, not this.
 */
export function excerptForDisplay(excerpt: string): string {
  return excerpt
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "$1")
    .replace(/(^|[^\w*])\*(\S(?:[^*]*?\S)?)\*(?![\w*])/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
}

/** Where the claim's passage is, or null when it has no locus a reader can use. */
export function claimLocus(claim: BriefClaim): string | null {
  return formatLocus(
    locusOf({
      startTime: claim.start_time,
      page: claim.pdf_page_number,
      pageLabel: claim.pdf_page_label,
      heading: claim.section_heading,
    }),
  )
}

/**
 * Said out loud when points were left out, and why. Dropping them silently would
 * make a two-point Brief read as the whole of what was written. Two reasons, kept
 * apart: a point that named no passage, and one that only repeated its quote --
 * the service stores the first and the second is what remains.
 */
export function droppedClaimsNote(
  brief: Pick<Brief, "claims" | "claims_proposed" | "claims_unresolved">,
): string | null {
  const noPassage = brief.claims_unresolved
  const repeated = brief.claims_proposed - brief.claims_unresolved - brief.claims.length
  const parts: string[] = []
  if (noPassage > 0) {
    parts.push(`${noPassage} ${noPassage === 1 ? "point" : "points"} that named no passage`)
  }
  if (repeated > 0) {
    parts.push(
      `${repeated} ${repeated === 1 ? "point that only repeated its" : "points that only repeated their"} quote`,
    )
  }
  return parts.length ? `Left out: ${parts.join(", ")}.` : null
}
