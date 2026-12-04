// InsightsAccordion -- collapsible wrapper that merges
// HealthReportPanel + DeckHealthPanel + StrugglingPanel under a
// single "Insights" disclosure. Section enumeration is driven by
// INSIGHTS_SECTIONS so the order/visibility is test-controlled.

import { useState } from "react"

import { INSIGHTS_SECTIONS, computeMasteryPct } from "@/lib/studyUtils"

import { DeckHealthPanel } from "./DeckHealthPanel"
import { Disclosure } from "./Disclosure"
import { GroundingPanel } from "./GroundingPanel"
import { HealthReportPanel } from "./HealthReportPanel"
import { StrugglingPanel } from "./StrugglingPanel"
import type { Flashcard } from "./types"

interface InsightsAccordionProps {
  documentId: string
  cards: Flashcard[]
}

export function InsightsAccordion({ documentId, cards }: InsightsAccordionProps) {
  const [isOpen, setIsOpen] = useState(false)
  const totalCards = cards.length
  const masteredPct = Math.round(computeMasteryPct(cards))

  return (
    <Disclosure
      open={isOpen}
      onToggle={() => setIsOpen((v) => !v)}
      title={`Insights (${totalCards} card${totalCards !== 1 ? "s" : ""}, ${masteredPct}% mastered)`}
    >
      {INSIGHTS_SECTIONS.includes("health_report") && <HealthReportPanel documentId={documentId} />}
      {INSIGHTS_SECTIONS.includes("grounding") && <GroundingPanel documentId={documentId} />}
      {INSIGHTS_SECTIONS.includes("bloom_audit") && <DeckHealthPanel documentId={documentId} />}
      {INSIGHTS_SECTIONS.includes("struggling") && <StrugglingPanel documentId={documentId} />}
    </Disclosure>
  )
}
