// Pure presentation helpers used by Study sub-components.
// No state, no fetches, no React -- safe to import anywhere.
import { chartColor } from "@/components/ui/chart-tooltip"
import type { ScoreTone } from "@/lib/studyApi"

/** Badge tone for the coverage score 0..1. */
export function coverageTone(score: number): ScoreTone {
  if (score >= 0.7) return "positive"
  if (score >= 0.4) return "caution"
  return "negative"
}

/** Bloom-bar fill by taxonomy level (1..6): remember/understand, apply/analyze, evaluate/create. */
export function bloomBarFill(level: number): string {
  if (level <= 2) return chartColor(8)
  if (level <= 4) return chartColor(1)
  return chartColor(5)
}

/** Fill for the "fragile cards" bar by avg FSRS stability (days). */
export function fragileBarColor(avgStability: number): string {
  if (avgStability < 2) return "bg-negative"
  if (avgStability <= 5) return "bg-caution"
  return "bg-positive"
}
