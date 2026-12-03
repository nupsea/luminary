import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import {
  progressLabel,
  progressPercent,
} from "@/components/goals/goalTypeMeta"
import type { Goal, GoalProgressMetrics } from "@/lib/goalsApi"

interface Props {
  goal: Goal
  metrics: GoalProgressMetrics | undefined
  loading?: boolean
  errored?: boolean
}

export function GoalProgressBar({ goal, metrics, loading, errored }: Props) {
  if (loading) {
    return (
      <div className="flex flex-col gap-1" aria-label="Loading goal progress">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-2 w-full rounded-full" />
      </div>
    )
  }
  if (errored || !metrics) {
    return (
      <div role="alert" className="text-caption text-negative-fg">
        Could not load progress
      </div>
    )
  }
  const label = progressLabel(
    goal.goal_type,
    metrics,
    goal.target_value,
    goal.target_unit,
  )
  const pct = progressPercent(metrics)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-caption text-ink-2">
        <span className="min-w-0 truncate">{label}</span>
        <span className="tabular-nums">{pct.toFixed(0)}%</span>
      </div>
      <Progress value={pct} label={`${goal.title} progress`} className="h-1.5" />
    </div>
  )
}
