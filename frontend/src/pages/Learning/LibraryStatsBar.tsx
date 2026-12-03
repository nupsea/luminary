// Compact single-row stats pills. Replaced the large LibraryOverview
// SSE panel; each pill fires a luminary:navigate event on click.

import { useQuery } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { StatPill } from "@/components/ui/stat-pill"
import { buildStatPillNavigateDetail, computeAvgMastery, STAT_PILL_LABELS } from "@/lib/learningUtils"

import { fetchDueCount, fetchNotesCount, fetchRecentSessions } from "./api"

interface LibraryStatsBarProps {
  totalDocuments: number
  isDocumentsLoading: boolean
}

export function LibraryStatsBar({ totalDocuments, isDocumentsLoading }: LibraryStatsBarProps) {
  const { data: dueData, isLoading: isDueLoading } = useQuery({
    queryKey: ["stats-due-count"],
    queryFn: fetchDueCount,
    staleTime: 60_000,
  })

  const { data: sessionsData, isLoading: isSessionsLoading } = useQuery({
    queryKey: ["stats-sessions"],
    queryFn: fetchRecentSessions,
    staleTime: 60_000,
  })

  const { data: notesCount, isLoading: isNotesLoading } = useQuery({
    queryKey: ["stats-notes-count"],
    queryFn: fetchNotesCount,
    staleTime: 60_000,
  })

  const avgMastery =
    sessionsData && !isSessionsLoading
      ? computeAvgMastery(sessionsData.items.map((s) => s.accuracy_pct))
      : null

  function handlePillClick(pill: "study" | "notes" | "progress") {
    window.dispatchEvent(
      new CustomEvent("luminary:navigate", { detail: buildStatPillNavigateDetail(pill) })
    )
  }

  const count = (loading: boolean, value: React.ReactNode) =>
    loading ? <Skeleton className="inline-block h-3 w-8" /> : value

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Library stats">
      <StatPill value={count(isDocumentsLoading, totalDocuments)} label={STAT_PILL_LABELS.books} />
      <StatLink onClick={() => handlePillClick("notes")} value={count(isNotesLoading, notesCount ?? 0)} label={STAT_PILL_LABELS.notes} />
      <StatLink
        onClick={() => handlePillClick("progress")}
        value={count(isSessionsLoading, avgMastery !== null ? `${avgMastery}%` : "--")}
        label={STAT_PILL_LABELS.mastery}
      />
      <StatLink onClick={() => handlePillClick("study")} value={count(isDueLoading, dueData?.due_today ?? 0)} label={STAT_PILL_LABELS.due} />
    </div>
  )
}

/** A StatPill that goes somewhere. */
function StatLink({ value, label, onClick }: { value: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <Button onClick={onClick} className="h-7 gap-1.5 rounded-full px-2.5 font-normal">
      <span className="font-semibold tabular-nums text-ink-1">{value}</span>
      <span className="text-ink-2">{label}</span>
    </Button>
  )
}
