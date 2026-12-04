// StrugglingPanel -- list of flashcards the learner has hit "Again"
// repeatedly in the last 14 days. Each row offers a "Re-read source"
// jump back to the originating section in the document reader.

import { useQuery } from "@tanstack/react-query"
import { BookOpen } from "lucide-react"
import { useNavigate } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet } from "@/lib/apiClient"
import { useAppStore } from "@/store"

import type { StrugglingCard } from "./types"

const fetchStrugglingCards = (documentId: string): Promise<StrugglingCard[]> =>
  apiGet<StrugglingCard[]>("/study/struggling", { document_id: documentId })

interface StrugglingPanelProps {
  documentId: string
}

export function StrugglingPanel({ documentId }: StrugglingPanelProps) {
  const navigate = useNavigate()
  const setActiveDocument = useAppStore((s) => s.setActiveDocument)

  const { data: cards = [], isLoading, isError } = useQuery<StrugglingCard[], Error>({
    queryKey: ["struggling", documentId],
    queryFn: () => fetchStrugglingCards(documentId),
    enabled: !!documentId,
  })

  function handleReread(card: StrugglingCard) {
    if (!card.document_id) return
    setActiveDocument(card.document_id)
    if (card.source_section_id) {
      void navigate(`/library?section_id=${encodeURIComponent(card.source_section_id)}`, { state: { from: "/study" } })
    } else {
      void navigate("/library", { state: { from: "/study" } })
    }
  }

  if (!documentId) return null

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-h3 font-semibold text-ink-1">Struggling cards</h2>

      {isLoading ? (
        <div className="flex flex-col gap-2">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      ) : isError ? (
        <Notice tone="negative">Failed to load struggling cards. Please try refreshing.</Notice>
      ) : cards.length === 0 ? (
        <p className="py-4 text-center text-body text-ink-2">No struggling cards in the last 14 days.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {cards.map((card) => (
            <div
              key={card.flashcard_id}
              className="flex items-start justify-between gap-3 rounded-lg border border-hairline bg-raised px-4 py-3"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <p className="truncate text-body text-ink-1">{card.question}</p>
                <Badge variant="negative" className="w-fit">
                  {card.again_count}x Again
                </Badge>
              </div>
              {card.source_section_id && (
                <Button onClick={() => handleReread(card)}>
                  <BookOpen />
                  Re-read source
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
