// MasteryPanel -- Concept mastery heatmap + weak-spots list +
// "no flashcards yet" chips, scoped to a single document chosen via a
// header dropdown. The data block is keyed by document id so switching
// documents remounts it with fresh loading state (no setState-in-effect).

import { useState } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SectionHeading } from "@/components/ui/heading"
import { Select } from "@/components/ui/input"

import { fetchMasteryConcepts, fetchMasteryHeatmap } from "./api"
import {
  EmptyState,
  SectionErrorCard,
  SectionSkeleton,
} from "./SharedUI"
import type {
  Document,
  MasteryConceptsResponse,
  MasteryHeatmapResponse,
} from "./types"
import { useSection } from "./useSection"
import { MASTERY_SCALE, NO_CARDS_CLS, masteryColor } from "./utils"

export function MasteryPanel({ documents }: { documents: Document[] }) {
  const [selectedDocId, setSelectedDocId] = useState<string>("")
  const docId = selectedDocId || documents[0]?.id || ""

  if (documents.length === 0) {
    return <EmptyState message="No documents yet. Ingest a document to see mastery data." />
  }

  return (
    <div className="flex flex-col gap-6">
      <label className="flex flex-col gap-1.5 sm:max-w-md">
        <span className="lum-eyebrow">Document</span>
        <Select value={docId} onChange={(e) => setSelectedDocId(e.target.value)}>
          {documents.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </Select>
      </label>

      {docId && <MasteryData key={docId} docId={docId} />}
    </div>
  )
}

function MasteryData({ docId }: { docId: string }) {
  const conceptsState = useSection<MasteryConceptsResponse | null>(
    "Mastery Concepts",
    () => fetchMasteryConcepts([docId]),
    null,
  )
  const heatmapState = useSection<MasteryHeatmapResponse | null>(
    "Mastery Heatmap",
    () => fetchMasteryHeatmap(docId),
    null,
  )

  const concepts = conceptsState.data?.concepts ?? []
  const heatmap = heatmapState.data
  const weakSpots = concepts.filter((c) => c.mastery < 0.4 && c.card_count >= 1).slice(0, 5)
  const noCards = concepts.filter((c) => c.no_flashcards).slice(0, 5)

  return (
    <>
      {/* Heatmap */}
      <section className="flex flex-col gap-3">
        <SectionHeading title="Concept mastery" />
        {heatmapState.loading ? (
          <SectionSkeleton rows={4} />
        ) : heatmapState.error ? (
          <SectionErrorCard name="Mastery Heatmap" />
        ) : !heatmap || heatmap.concepts.length === 0 ? (
          <EmptyState message="No entities found for this document. Ensure the document has been enriched." />
        ) : (
          <div className="overflow-auto rounded-lg border border-hairline">
            <table className="border-collapse text-caption">
              <thead>
                <tr>
                  <th className="min-w-24 bg-sunken px-3 py-2 text-left font-medium text-ink-2">
                    Concept \ Chapter
                  </th>
                  {heatmap.chapters.map((ch) => (
                    <th
                      key={ch}
                      className="min-w-20 bg-sunken px-2 py-2 text-center font-medium text-ink-2"
                      title={ch}
                    >
                      {ch.length > 14 ? ch.slice(0, 12) + "…" : ch}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {heatmap.concepts.map((concept) => (
                  <tr key={concept} className="border-t border-hairline">
                    <td className="px-3 py-1 font-medium text-ink-1">{concept}</td>
                    {heatmap.chapters.map((chapter) => {
                      const cell = heatmap.cells.find(
                        (c) => c.chapter === chapter && c.concept === concept,
                      )
                      const mastery = cell?.mastery ?? null
                      const cardCount = cell?.card_count ?? 0
                      return (
                        <td key={chapter} className="px-1 py-1 text-center">
                          <div
                            className={`mx-auto h-6 w-12 rounded ${masteryColor(mastery)}`}
                            title={
                              mastery === null
                                ? `${concept} / ${chapter}: no flashcards`
                                : `${concept} / ${chapter}: mastery ${(mastery * 100).toFixed(0)}% (${cardCount} cards)`
                            }
                          />
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 p-3 text-caption text-ink-2">
              <span className="flex items-center gap-1.5">
                <span className={`h-3 w-6 rounded-sm ${NO_CARDS_CLS}`} /> No cards
              </span>
              {MASTERY_SCALE.map((s) => (
                <span key={s.label} className="flex items-center gap-1.5">
                  <span className={`h-3 w-6 rounded-sm ${s.cls}`} /> {s.label}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading title="Weak spots" />
        {conceptsState.loading ? (
          <SectionSkeleton rows={3} />
        ) : conceptsState.error ? (
          <SectionErrorCard name="Weak Spots" />
        ) : weakSpots.length === 0 ? (
          <EmptyState message="No weak spots. Either mastery is solid or no flashcards exist yet." />
        ) : (
          <div className="flex flex-col gap-2">
            <ul className="divide-y divide-hairline rounded-lg border border-hairline">
              {weakSpots.map((c) => (
                <li key={c.concept} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5">
                  <span className="text-ui font-medium text-ink-1">{c.concept}</span>
                  <span className="flex items-center gap-3 text-caption tabular-nums text-ink-2">
                    <span>{(c.mastery * 100).toFixed(0)}% mastery</span>
                    <span>{c.card_count} cards</span>
                    {c.due_soon > 0 && <Badge variant="caution">{c.due_soon} due soon</Badge>}
                  </span>
                </li>
              ))}
            </ul>
            <Button
              variant="primary"
              onClick={() =>
                window.dispatchEvent(new CustomEvent("luminary:navigate", { detail: { tab: "study", documentId: docId } }))
              }
              className="self-start"
            >
              Study this document
            </Button>
          </div>
        )}
      </section>

      {noCards.length > 0 && (
        <section className="flex flex-col gap-3">
          <SectionHeading title="No flashcards yet" />
          <div className="flex flex-wrap gap-2">
            {noCards.map((c) => (
              <Badge key={c.concept}>{c.concept}</Badge>
            ))}
          </div>
        </section>
      )}
    </>
  )
}
