// One expandable row inside the session summary. Click toggles the detail
// panel, which shows the reference answer beside the verdict.
//
// The two used to be a flip: an "Answer/Evaluation" pill replaced one with the
// other. A learner deciding whether a score is fair is comparing what they said
// against what the card says, and that comparison cannot be made one at a time
// from memory. The grader is given this answer for reference; so is the reader.

import { ChevronDown, ChevronUp } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { type TeachbackResultItem, scoreTone } from "@/lib/studyApi"

import { InlineTeachbackFeedback } from "./InlineTeachbackFeedback"

interface ExpandableResultRowProps {
  result: TeachbackResultItem
  fallbackQuestion: string
  isExpanded: boolean
  onToggle: () => void
}

export function ExpandableResultRow({
  result,
  fallbackQuestion,
  isExpanded,
  onToggle,
}: ExpandableResultRowProps) {
  const expected = result.expected_answer?.trim()

  return (
    <div
      data-testid="result-row"
      className="cursor-pointer rounded-lg border border-hairline bg-raised p-4 transition-colors hover:bg-hover"
      onClick={onToggle}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="flex-1 text-body font-medium text-ink-1">
          {result.question || fallbackQuestion}
        </p>
        <div className="flex items-center gap-2 text-ink-2">
          <Badge variant={scoreTone(result.score ?? 0)} className="tabular-nums">
            {result.score}/100
          </Badge>
          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </div>
      </div>

      {isExpanded && (
        <div
          className="mt-3 border-t border-hairline pt-3"
          onClick={(e) => e.stopPropagation()}
        >
          {result.user_explanation && (
            <div className="mb-3">
              <p className="text-caption font-medium text-ink-2">Your explanation:</p>
              <blockquote className="mt-1 border-l-2 border-hairline pl-3 text-caption italic text-ink-1">
                {result.user_explanation}
              </blockquote>
            </div>
          )}

          <div
            data-testid="expected-answer"
            className="mb-3 rounded-md border border-positive/40 bg-positive-soft p-3"
          >
            <div className="lum-eyebrow mb-1 text-positive-fg">What the card says</div>
            <p className="whitespace-pre-wrap text-caption text-ink-1">
              {expected || "No reference answer available for this card."}
            </p>
          </div>

          <InlineTeachbackFeedback result={result} />
        </div>
      )}
    </div>
  )
}
