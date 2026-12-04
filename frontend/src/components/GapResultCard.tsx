import { CheckCircle2, StickyNote, XCircle } from "lucide-react"

import { GapsToFlashcards } from "@/components/GapsToFlashcards"
import { Button } from "@/components/ui/button"
import { Eyebrow } from "@/components/ui/heading"
import { Notice } from "@/components/ui/notice"

export interface GapCardData {
  type: "gap_result"
  error?: string
  gaps: string[]
  covered: string[]
  query_used?: string
  document_id?: string
  auto_collection_id?: string
}

interface GapResultCardProps {
  data: GapCardData
  documentId?: string
}

export function GapResultCard({ data, documentId }: GapResultCardProps) {
  if (data.error) return <Notice tone="caution">{data.error}</Notice>

  const hasGaps = data.gaps.length > 0
  const hasCovered = data.covered.length > 0

  if (!hasGaps && !hasCovered) {
    return <p className="text-ui text-ink-2">No analysis available. Ask about a document with linked notes.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      <Eyebrow>Gap analysis</Eyebrow>

      {!hasGaps && <Notice tone="positive">No significant gaps detected: your notes cover this material well.</Notice>}

      {hasGaps && (
        <div>
          <p className="mb-1 text-caption font-medium text-negative-fg">Concepts you missed</p>
          <ul className="flex flex-col gap-1">
            {data.gaps.map((gap, i) => (
              <li key={i} className="flex items-start gap-1.5 text-ui text-ink-1">
                <XCircle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-negative-fg" />
                <span className="flex-1">{gap}</span>
                <Button
                  variant="ghost"
                  title="Take a note on this"
                  className="-my-1 h-6 shrink-0 gap-1 px-1.5 text-caption [&_svg]:size-3"
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent("luminary:navigate", {
                        detail: {
                          tab: "notes",
                          prefilledContent: `# ${gap}`,
                          collectionId: data.auto_collection_id ?? undefined,
                        },
                      }),
                    )
                  }}
                >
                  <StickyNote aria-hidden />
                  Note
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasCovered && (
        <div>
          <p className="mb-1 text-caption font-medium text-positive-fg">Well covered</p>
          <ul className="flex flex-col gap-1">
            {data.covered.map((item, i) => (
              <li key={i} className="flex items-start gap-1.5 text-ui text-ink-1">
                <CheckCircle2 aria-hidden className="mt-0.5 size-3.5 shrink-0 text-positive-fg" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <GapsToFlashcards
        gaps={data.gaps}
        documentId={data.document_id ?? documentId ?? ""}
        label="Generate flashcards for these gaps"
      />
    </div>
  )
}
