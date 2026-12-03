// Side sheet: a goal's progress, its linked sessions, and Edit/Complete/Archive/Delete.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, CheckCircle2, Pencil, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Eyebrow } from "@/components/ui/heading"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { GoalProgressBar } from "./GoalProgressBar"
import { GoalEditDialog } from "./GoalEditDialog"
import { GOAL_STATUS_BADGE, GOAL_TYPE_ICON, GOAL_TYPE_LABEL } from "./goalTypeMeta"
import {
  type Goal,
  type GoalProgress,
  type LinkedSession,
  archiveGoal,
  completeGoal,
  deleteGoal,
  getGoal,
  getGoalProgress,
  getLinkedSessions,
} from "@/lib/goalsApi"

interface Props {
  goalId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function GoalDetailPanel({ goalId, open, onOpenChange }: Props) {
  const qc = useQueryClient()
  const [editOpen, setEditOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  // A delete confirmation left open must not carry over to the next goal opened.
  const handleOpenChange = (o: boolean) => {
    if (!o) setConfirmDelete(false)
    onOpenChange(o)
  }

  const goalQuery = useQuery<Goal>({
    queryKey: ["goal", goalId],
    queryFn: () => {
      if (!goalId) throw new Error("No goal id")
      return getGoal(goalId)
    },
    enabled: open && !!goalId,
    staleTime: 30_000,
  })

  const progressQuery = useQuery<GoalProgress>({
    queryKey: ["goal-progress", goalId],
    queryFn: () => {
      if (!goalId) throw new Error("No goal id")
      return getGoalProgress(goalId)
    },
    enabled: open && !!goalId,
    staleTime: 30_000,
  })

  const sessionsQuery = useQuery<LinkedSession[]>({
    queryKey: ["goal-sessions", goalId],
    queryFn: () => {
      if (!goalId) throw new Error("No goal id")
      return getLinkedSessions(goalId, 20)
    },
    enabled: open && !!goalId,
    staleTime: 30_000,
  })

  function invalidateAll() {
    void qc.invalidateQueries({ queryKey: ["goals"] })
    if (goalId) {
      void qc.invalidateQueries({ queryKey: ["goal", goalId] })
      void qc.invalidateQueries({ queryKey: ["goal-progress", goalId] })
      void qc.invalidateQueries({ queryKey: ["goal-sessions", goalId] })
    }
  }

  const archiveMutation = useMutation({
    mutationFn: () => {
      if (!goalId) throw new Error("No goal id")
      return archiveGoal(goalId)
    },
    onSuccess: invalidateAll,
  })

  const completeMutation = useMutation({
    mutationFn: () => {
      if (!goalId) throw new Error("No goal id")
      return completeGoal(goalId)
    },
    onSuccess: invalidateAll,
  })

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!goalId) throw new Error("No goal id")
      return deleteGoal(goalId)
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["goals"] })
      handleOpenChange(false)
    },
  })

  const goal = goalQuery.data
  const isLoading = goalQuery.isLoading || progressQuery.isLoading
  const metrics = progressQuery.data?.metrics

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent className="flex flex-col overflow-y-auto max-sm:w-full sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Goal</SheetTitle>
          <SheetDescription className="sr-only">Progress, linked sessions and actions for this goal.</SheetDescription>
        </SheetHeader>

        {isLoading ? (
          <div className="mt-4 flex flex-col gap-3" aria-label="Loading goal">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ) : goalQuery.isError || !goal ? (
          <Notice tone="negative" className="mt-4">Could not load goal.</Notice>
        ) : (
          <div className="mt-2 flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const TypeIcon = GOAL_TYPE_ICON[goal.goal_type]
                  return (
                    <Badge>
                      <TypeIcon aria-hidden className="size-3" />
                      {GOAL_TYPE_LABEL[goal.goal_type]}
                    </Badge>
                  )
                })()}
                <Badge variant={GOAL_STATUS_BADGE[goal.status]} className="capitalize">{goal.status}</Badge>
              </div>
              <h2 className="text-h3 font-semibold text-ink-1">{goal.title}</h2>
              {goal.description && (
                <p className="whitespace-pre-wrap text-body text-ink-2">{goal.description}</p>
              )}
            </div>

            <section className="flex flex-col gap-2">
              <Eyebrow>Progress</Eyebrow>
              <GoalProgressBar
                goal={goal}
                metrics={metrics}
                loading={progressQuery.isLoading}
                errored={progressQuery.isError}
              />
              {metrics && (
                <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-caption text-ink-2">
                  <dt>Sessions completed</dt>
                  <dd className="tabular-nums text-ink-1">{metrics.sessions_completed ?? 0}</dd>
                  {goal.goal_type === "recall" && metrics.avg_retention != null && (
                    <>
                      <dt>Average retention</dt>
                      <dd className="tabular-nums text-ink-1">{(metrics.avg_retention * 100).toFixed(0)}%</dd>
                    </>
                  )}
                  {metrics.surface_minutes && Object.keys(metrics.surface_minutes).length > 0 && (
                    <>
                      <dt>Activity mix</dt>
                      <dd className="tabular-nums text-ink-1">
                        {Object.entries(metrics.surface_minutes)
                          .map(([surface, minutes]) => `${surface} ${minutes}m`)
                          .join(", ")}
                      </dd>
                    </>
                  )}
                </dl>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <Eyebrow>Linked sessions</Eyebrow>
              {sessionsQuery.isLoading ? (
                <div className="flex flex-col gap-1">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-full" />
                </div>
              ) : sessionsQuery.isError ? (
                <Notice tone="negative">Could not load sessions.</Notice>
              ) : !sessionsQuery.data || sessionsQuery.data.length === 0 ? (
                <p className="text-ui text-ink-2">No sessions yet. Attach this goal when you start a focus session.</p>
              ) : (
                <ul className="flex max-h-64 flex-col divide-y divide-hairline overflow-y-auto rounded-md border border-hairline">
                  {sessionsQuery.data.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-1.5 text-caption">
                      <span className="tabular-nums text-ink-2">{new Date(s.started_at).toLocaleString()}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-ink-2">{s.surface}</span>
                        <span className="tabular-nums text-ink-1">{s.focus_minutes}m</span>
                        <span className={s.status === "completed" ? "text-positive-fg" : "text-ink-3"}>{s.status}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setEditOpen(true)} disabled={goal.status === "archived"}>
                  <Pencil aria-hidden />
                  Edit
                </Button>
                <Button
                  onClick={() => completeMutation.mutate()}
                  disabled={completeMutation.isPending || goal.status === "completed" || goal.status === "archived"}
                >
                  <CheckCircle2 aria-hidden />
                  Complete
                </Button>
                <Button
                  onClick={() => archiveMutation.mutate()}
                  disabled={archiveMutation.isPending || goal.status === "archived"}
                >
                  <Archive aria-hidden />
                  Archive
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setConfirmDelete(true)}
                  disabled={deleteMutation.isPending}
                  className="text-negative-fg hover:text-negative-fg sm:ml-auto"
                >
                  <Trash2 aria-hidden />
                  Delete
                </Button>
              </div>

              {confirmDelete && (
                <Notice
                  tone="negative"
                  className="mt-2 flex-col items-stretch sm:flex-row sm:items-center"
                  action={
                    <div className="flex gap-2">
                      <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
                      <Button variant="danger" onClick={() => deleteMutation.mutate()} disabled={deleteMutation.isPending}>
                        Delete goal
                      </Button>
                    </div>
                  }
                >
                  Delete this goal? Its focus sessions are kept and unlinked.
                </Notice>
              )}
            </section>
          </div>
        )}

        <GoalEditDialog goal={goal ?? null} open={editOpen} onOpenChange={setEditOpen} />
      </SheetContent>
    </Sheet>
  )
}
