import { useState } from "react"
import { useQueries, useQuery } from "@tanstack/react-query"
import { Plus } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SectionHeading } from "@/components/ui/heading"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { stripMarkdown } from "@/lib/utils"
import { GoalCreateDialog } from "./GoalCreateDialog"
import { GoalDetailPanel } from "./GoalDetailPanel"
import { GoalProgressBar } from "./GoalProgressBar"
import { GOAL_STATUS_BADGE, GOAL_TYPE_ICON, GOAL_TYPE_LABEL } from "./goalTypeMeta"
import {
  type Goal,
  type GoalProgress,
  getGoalProgress,
  listGoals,
} from "@/lib/goalsApi"

export function GoalsList() {
  const [createOpen, setCreateOpen] = useState(false)
  const [detailGoalId, setDetailGoalId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)

  const goalsQuery = useQuery<Goal[]>({
    queryKey: ["goals", showAll ? "all" : "active"],
    queryFn: () => (showAll ? listGoals() : listGoals("active")),
    staleTime: 30_000,
  })

  const goals = goalsQuery.data ?? []

  // Run a /progress query per visible goal. useQueries lets each one fail
  // independently (one bad goal doesn't kill the others).
  const progressQueries = useQueries({
    queries: goals.map((g) => ({
      queryKey: ["goal-progress", g.id],
      queryFn: () => getGoalProgress(g.id),
      staleTime: 30_000,
    })),
  })

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        title="Goals"
        action={
          <>
            <SegmentedControl
              label="Which goals"
              value={showAll ? "all" : "active"}
              options={[
                { value: "active", label: "Active" },
                { value: "all", label: "All" },
              ]}
              onChange={(v) => setShowAll(v === "all")}
            />
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden />
              New goal
            </Button>
          </>
        }
      />

      {goalsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2" aria-label="Loading goals">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : goalsQuery.isError ? (
        <Notice tone="negative">Could not load goals.</Notice>
      ) : goals.length === 0 ? (
        <p className="rounded-lg border border-dashed border-hairline px-4 py-6 text-center text-ui text-ink-2">
          {showAll ? "No goals yet." : "No active goals."}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {goals.map((g, idx) => {
            const pq = progressQueries[idx]
            const progress: GoalProgress | undefined = pq?.data
            const TypeIcon = GOAL_TYPE_ICON[g.goal_type]
            return (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => setDetailGoalId(g.id)}
                  className="flex w-full flex-col gap-2 rounded-lg border border-hairline bg-raised p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <Badge>
                        <TypeIcon aria-hidden className="size-3" />
                        {GOAL_TYPE_LABEL[g.goal_type]}
                      </Badge>
                      {g.status !== "active" && <Badge variant={GOAL_STATUS_BADGE[g.status]} className="capitalize">{g.status}</Badge>}
                    </div>
                    <span className="truncate text-body font-medium text-ink-1">{g.title}</span>
                    {g.description && (
                      <span className="truncate text-caption text-ink-2">{stripMarkdown(g.description)}</span>
                    )}
                  </div>
                  <GoalProgressBar
                    goal={g}
                    metrics={progress?.metrics}
                    loading={pq?.isLoading}
                    errored={pq?.isError}
                  />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <GoalCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
      <GoalDetailPanel
        goalId={detailGoalId}
        open={detailGoalId !== null}
        onOpenChange={(o) => {
          if (!o) setDetailGoalId(null)
        }}
      />
    </section>
  )
}
