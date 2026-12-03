/**
 * SourceCitationChips — 
 *
 * Renders clickable citation chips for chat answers.  Each chip links to the
 * exact section/page in DocumentReader.  Chips fade in after the 'sources'
 * payload arrives in the SSE done event (i.e. when isStreaming is false).
 *
 * The pure helpers live in @/lib/citationUtils and are tested there.
 */

import { Badge } from "@/components/ui/badge"
import { citationLocusText, deduplicateCitations, type SourceCitation } from "@/lib/citationUtils"

export type { SourceCitation }

interface Props {
  citations: SourceCitation[]
  navigateToCitation: (c: SourceCitation) => void
}

export function SourceCitationChips({ citations, navigateToCitation }: Props) {
  const deduped = deduplicateCitations(citations)
  if (deduped.length === 0) return null

  return (
    <div className="mt-3 space-y-1 animate-in fade-in duration-300">
      <span className="text-caption font-medium text-ink-2">
        From {deduped.length} {deduped.length === 1 ? "source" : "sources"}
      </span>
      <div className="flex flex-wrap gap-1.5 mt-1">
        {deduped.map((c, i) => {
          const titleAbbrev = c.document_title
            ? `${c.document_title.slice(0, 20)}${c.document_title.length > 20 ? "..." : ""}`
            : "Doc"
          const headingOrSnippet = c.section_heading || c.section_preview_snippet || ""
          const headingAbbrev = headingOrSnippet
            ? ` / ${headingOrSnippet.slice(0, 30)}${headingOrSnippet.length > 30 ? "..." : ""}`
            : ""
          const locusLabel = citationLocusText(c)
          const tooltipLines = [
            c.document_title,
            c.section_heading,
            c.section_preview_snippet,
          ]
            .filter(Boolean)
            .join("\n")

          return (
            <button
              key={i}
              type="button"
              onClick={() => navigateToCitation(c)}
              title={tooltipLines}
              className="inline-flex max-w-full items-center rounded-sm"
            >
              <Badge variant="info" className="max-w-full cursor-pointer truncate transition-opacity hover:opacity-80">
                <span className="truncate">{titleAbbrev}{headingAbbrev}{locusLabel}</span>
              </Badge>
            </button>
          )
        })}
      </div>
    </div>
  )
}
