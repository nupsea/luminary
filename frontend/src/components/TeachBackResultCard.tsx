import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react"

import { GapsToFlashcards } from "@/components/GapsToFlashcards"
import { RubricCard, type Rubric } from "@/components/RubricCard"
import { Notice } from "@/components/ui/notice"

export interface TeachBackCardData {
  type: "teach_back_result"
  correct: string[]
  misconceptions: string[]
  gaps: string[]
  encouragement: string
  document_id: string
  error?: string
  error_detail?: string
  rubric?: Rubric | null  // structured rubric; null for legacy rows
}

interface TeachBackResultCardProps {
  data: TeachBackCardData
}

/** One labelled list in the legacy (pre-rubric) result: a heading ink, an icon and its items. */
function ResultList({
  title,
  items,
  icon: Icon,
  ink,
}: {
  title: string
  items: string[]
  icon: typeof CheckCircle2
  ink: string
}) {
  if (items.length === 0) return null
  return (
    <div>
      <p className={`mb-1 text-caption font-medium ${ink}`}>{title}</p>
      <ul className="flex flex-col gap-1">
        {items.map((item, i) => (
          <li key={i} className="flex items-start gap-1.5 text-ui text-ink-1">
            <Icon aria-hidden className={`mt-0.5 size-3.5 shrink-0 ${ink}`} />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function TeachBackResultCard({ data }: TeachBackResultCardProps) {
  if (data.error) return <Notice tone="caution">{data.error}</Notice>

  const encouragement = data.encouragement && (
    <p className="text-ui italic text-ink-2">{data.encouragement}</p>
  )

  // if rubric is present, render RubricCard (primary path)
  if (data.rubric) {
    return (
      <div className="flex flex-col gap-3">
        {encouragement}
        <RubricCard rubric={data.rubric} documentId={data.document_id} />
      </div>
    )
  }

  // Legacy rendering path (rubric is null/undefined)
  const allEmpty = data.correct.length + data.misconceptions.length + data.gaps.length === 0
  return (
    <div className="flex flex-col gap-3">
      {encouragement}
      {allEmpty && <Notice tone="positive">Excellent explanation! Nothing to correct.</Notice>}
      <ResultList title="What you got right" items={data.correct} icon={CheckCircle2} ink="text-positive-fg" />
      <ResultList title="Misconceptions to correct" items={data.misconceptions} icon={XCircle} ink="text-negative-fg" />
      <ResultList title="Gaps to fill" items={data.gaps} icon={AlertTriangle} ink="text-caution-fg" />
      <GapsToFlashcards gaps={data.gaps} documentId={data.document_id} label="Add gaps to my flashcards" />
    </div>
  )
}
