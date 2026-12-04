// WeakAreasPanel -- per-section list of weak flashcard groups for a
// document. Clicking a section invokes the parent's filter callback
// (typically scrolls to / filters the FlashcardManager search).

import { useQuery } from "@tanstack/react-query"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { apiGet } from "@/lib/apiClient"

import type { GapResult } from "./types"
import { fragileBarColor } from "./utils"

async function fetchGaps(documentId: string): Promise<GapResult[]> {
  try {
    return await apiGet<GapResult[]>(`/study/gaps/${documentId}`)
  } catch {
    return []
  }
}

interface WeakAreasPanelProps {
  documentId: string
  onSelectSection: (heading: string) => void
}

export function WeakAreasPanel({ documentId, onSelectSection }: WeakAreasPanelProps) {
  const { data: gaps = [], isLoading } = useQuery<GapResult[]>({
    queryKey: ["gaps", documentId],
    queryFn: () => fetchGaps(documentId),
    staleTime: 30_000,
  })

  if (isLoading) return null
  if (gaps.length === 0) return null

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-title font-semibold text-ink-1">Weak Areas</h3>
      <div className="flex flex-col gap-2">
        {gaps.map((gap, i) => {
          const pct = Math.min(100, Math.round((gap.avg_stability / 10) * 100))
          const heading = gap.section_heading ?? "Unsectioned"
          return (
            <Button
              key={i}
              variant="ghost"
              onClick={() => {
                if (gap.section_heading) onSelectSection(gap.section_heading)
              }}
              className="h-auto flex-col items-stretch gap-1.5 whitespace-normal rounded-lg border border-hairline bg-sunken p-3 text-left font-normal"
            >
              <div className="flex items-center gap-2">
                <span className="flex-1 text-body font-medium text-ink-1">{heading}</span>
                <Badge variant="negative">{gap.weak_card_count} weak</Badge>
              </div>
              {/* Fragility bar */}
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-hairline">
                <div
                  className={`h-full rounded-full transition-all ${fragileBarColor(gap.avg_stability)}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="text-caption text-ink-2">avg stability: {gap.avg_stability.toFixed(2)}</span>
            </Button>
          )
        })}
      </div>
    </section>
  )
}
