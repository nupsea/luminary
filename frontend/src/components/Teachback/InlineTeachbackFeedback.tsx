// Inline rubric feedback shown both in TeachbackPanel (per-card after submit)
// and inside ExpandableResultRow on the results panel.

import { AlertTriangle, Check, X as XIcon } from "lucide-react"
import type { LucideIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { type TeachbackResultItem, scoreTone } from "@/lib/studyApi"

import { PASS_MARK, completenessNote } from "./latestAttempts"

export function InlineTeachbackFeedback({ result }: { result: TeachbackResultItem }) {
  const score = result.score ?? 0
  const passed = score >= PASS_MARK
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <Badge variant={scoreTone(score)} className="tabular-nums">
          {score}/100
        </Badge>
        <span className={`text-body font-medium ${passed ? "text-positive-fg" : "text-caution-fg"}`}>
          {passed ? "Good explanation!" : "Needs improvement"}
        </span>
      </div>

      {/* Accuracy and completeness move the score; both are shown, with their evidence. */}
      {result.rubric ? (
        <div className="flex flex-col gap-2 rounded-md bg-sunken p-3 text-caption">
          <p className="lum-eyebrow">Why this score</p>
          <Dimension
            label="Accuracy"
            score={result.rubric.accuracy.score}
            body={
              result.rubric.accuracy.evidence
                ? `Passage: "${result.rubric.accuracy.evidence}"`
                : "The evaluator quoted nothing this check could find in the passage."
            }
          />
          <Dimension
            label="Completeness"
            score={result.rubric.completeness.score}
            body={completenessNote(result.rubric.completeness)}
          />
          {/* No Clarity row: it has no passage behind it and no feedback text, so it
              read as blank. A clarity comment was tried on the local grader: empty on
              7 of 10 answers, about content when present, and it moved the scores. */}
        </div>
      ) : (
        // Accuracy or completeness came back missing or out of range, so there is
        // no breakdown to print. Saying so beats an absence the reader reads as
        // "no notes".
        <p className="rounded-md bg-sunken p-3 text-caption text-ink-2">
          No breakdown came back for this attempt -- the score above stands on its own.
        </p>
      )}

      <PointList title="Correct" items={result.correct_points} icon={Check} ink="text-positive-fg" />
      <PointList title="Missing" items={result.missing_points} icon={AlertTriangle} ink="text-caution-fg" />
      <PointList title="Misconceptions" items={result.misconceptions} icon={XIcon} ink="text-negative-fg" />
    </div>
  )
}

function PointList({ title, items, icon: Icon, ink }: { title: string; items: string[]; icon: LucideIcon; ink: string }) {
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-0.5">
      <p className={`text-caption font-semibold ${ink}`}>{title}</p>
      {items.map((p, i) => (
        <div key={i} className="flex items-start gap-1.5 text-caption text-ink-1">
          <Icon size={12} className={`mt-0.5 shrink-0 ${ink}`} />
          {p}
        </div>
      ))}
    </div>
  )
}

function Dimension({ label, score, body }: { label: string; score: number; body: string }) {
  return (
    <div className="flex gap-2">
      {/* 0-100 per dimension, the scale _TEACHBACK_USER_TMPL asks the model for
          -- not the 0-5 a rubric is usually assumed to use. */}
      <span className="w-28 shrink-0 font-semibold text-ink-1">
        {label} {score}/100
      </span>
      <span className="flex-1 text-ink-2">{body}</span>
    </div>
  )
}
