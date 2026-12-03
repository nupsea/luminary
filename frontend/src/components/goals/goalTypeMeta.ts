// goalTypeMeta — maps goal types to display metadata and focus surface; pure so vitest can cover without DOM

import { BookOpen, Brain, Compass, GraduationCap, Pencil, type LucideIcon } from "lucide-react"
import type { BadgeVariant } from "@/components/ui/badge"
import type { Goal, GoalType, GoalProgressMetrics, TargetUnit } from "@/lib/goalsApi"
import type { Surface } from "@/lib/focusUtils"

export const GOAL_TYPE_LABEL: Record<GoalType, string> = {
  studying: "Studying",
  read: "Read",
  recall: "Recall",
  write: "Write",
  explore: "Explore",
}

export const GOAL_TYPE_ICON: Record<GoalType, LucideIcon> = {
  studying: GraduationCap,
  read: BookOpen,
  recall: Brain,
  write: Pencil,
  explore: Compass,
}

export const TARGET_UNITS: TargetUnit[] = ["minutes", "pages", "cards", "notes", "turns"]

/** Parses the target field: blank means no target; anything else must be a positive integer. */
export function parseTarget(raw: string): { value: number | null } | { error: string } {
  const tv = raw.trim()
  if (tv === "") return { value: null }
  const n = Number(tv)
  if (!Number.isInteger(n) || n < 1) return { error: "Target must be a whole number of at least 1" }
  return { value: n }
}

export const GOAL_STATUS_BADGE: Record<Goal["status"], BadgeVariant> = {
  active: "info",
  paused: "caution",
  completed: "positive",
  archived: "neutral",
}

// Map a goal type to the focus-pill surface that genuinely contributes to its
// progress. Returns "none" only if no surface meaningfully attributes.
export function expectedSurfaceForGoalType(goalType: GoalType): Surface {
  switch (goalType) {
    case "studying":
      return "none"
    case "read":
      return "read"
    case "recall":
      return "recall"
    case "write":
      return "write"
    case "explore":
      return "explore"
  }
}

export function acceptedSurfacesForGoalType(goalType: GoalType): Surface[] {
  switch (goalType) {
    case "studying":
      return ["read", "recall", "write", "explore", "none"]
    case "read":
      return ["read", "write"]
    case "recall":
      return ["recall"]
    case "write":
      return ["write"]
    case "explore":
      return ["explore"]
  }
}

// Suggest a default target_unit per goal type. The user can still override.
export function defaultTargetUnitForGoalType(goalType: GoalType): TargetUnit {
  switch (goalType) {
    case "studying":
      return "minutes"
    case "read":
      return "minutes"
    case "recall":
      return "cards"
    case "write":
      return "notes"
    case "explore":
      return "turns"
  }
}

// Render the progress label for a goal of the given type, given its metrics
// dict and (optional) target value+unit. Returns a single concise line.
export function progressLabel(
  goalType: GoalType,
  metrics: GoalProgressMetrics,
  targetValue: number | null,
  targetUnit: TargetUnit | null,
): string {
  const unit = targetUnit ?? defaultTargetUnitForGoalType(goalType)
  let actual: number
  switch (goalType) {
    case "studying":
      actual = metrics.minutes_focused ?? 0
      break
    case "read":
      actual = metrics.minutes_focused ?? 0
      break
    case "recall":
      actual = metrics.cards_reviewed ?? 0
      break
    case "write":
      actual = metrics.notes_created ?? 0
      break
    case "explore":
      actual = metrics.turns ?? 0
      break
  }
  if (targetValue === null || targetValue === undefined) {
    return `${actual} ${unit}`
  }
  return `${actual} / ${targetValue} ${unit}`
}

// Pct used to drive the progress bar; clamps 0..100, defaults to 0 when missing.
export function progressPercent(metrics: GoalProgressMetrics): number {
  const v = metrics.completed_pct
  if (v === undefined || v === null || Number.isNaN(v)) return 0
  return Math.max(0, Math.min(100, v))
}

// Surface mismatch test. Returns null when no warning should render, otherwise
// returns a short user-facing string.
export function surfaceMismatchWarning(
  goalType: GoalType,
  inferredSurface: Surface,
): string | null {
  const accepted = acceptedSurfacesForGoalType(goalType)
  if (accepted.includes(inferredSurface)) return null
  // We only nag when the user is on one of the four learning surfaces and it
  // disagrees. Unknown surface ("none") is not flagged.
  if (inferredSurface === "none") return null
  const expected = expectedSurfaceForGoalType(goalType)
  return `This goal is ${expected} but the active tab is ${inferredSurface} -- progress may not count.`
}
