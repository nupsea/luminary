// HealthReportPanel -- orphaned / mastered / stale /
// uncovered / hotspot metrics for a document's flashcard deck.
// Five-pill summary plus two batch actions: archive mastered cards
// and queue generation for uncovered sections.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Check, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Badge, type BadgeVariant } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPost } from "@/lib/apiClient"

import { Disclosure } from "./Disclosure"
import type { DeckHealthReport } from "./types"

const fetchDeckHealth = (documentId: string): Promise<DeckHealthReport> =>
  apiGet<DeckHealthReport>(`/flashcards/health/${documentId}`)

const archiveMastered = (documentId: string): Promise<{ archived: number }> =>
  apiPost<{ archived: number }>(`/flashcards/health/${documentId}/archive-mastered`)

const fillUncovered = (documentId: string, sectionIds: string[]): Promise<{ queued: number }> =>
  apiPost<{ queued: number }>(`/flashcards/health/${documentId}/fill-uncovered`, { section_ids: sectionIds })

function Metric({ value, label, tone }: { value: React.ReactNode; label: string; tone: BadgeVariant }) {
  return (
    <Badge variant={tone} className="max-w-full">
      <span className="truncate font-semibold tabular-nums">{value}</span>
      {label}
    </Badge>
  )
}

interface HealthReportPanelProps {
  documentId: string
}

export function HealthReportPanel({ documentId }: HealthReportPanelProps) {
  const [isOpen, setIsOpen] = useState(false)
  const qc = useQueryClient()

  const { data: report, isLoading, isError, refetch } = useQuery<DeckHealthReport, Error>({
    queryKey: ["health", documentId],
    queryFn: () => fetchDeckHealth(documentId),
    staleTime: 300_000,
    enabled: isOpen,
  })

  const archiveMutation = useMutation({
    mutationFn: () => archiveMastered(documentId),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["health", documentId] })
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success(`Archived ${data.archived} mastered cards`)
    },
    onError: () => {
      toast.error("Failed to archive mastered cards")
    },
  })

  const fillMutation = useMutation({
    mutationFn: () => fillUncovered(documentId, report?.uncovered_section_ids ?? []),
    onSuccess: (data) => {
      toast.success(`Generating cards for ${data.queued} uncovered sections in background`)
    },
    onError: () => {
      toast.error("Failed to queue uncovered section fill")
    },
  })

  const totalCards = (report?.orphaned ?? 0) + (report?.mastered ?? 0) + (report?.stale ?? 0)

  return (
    <Disclosure title="Health Report" open={isOpen} onToggle={() => setIsOpen((v) => !v)}>
      {isLoading && (
        <div className="flex flex-col gap-2" aria-label="Loading health report">
          {[60, 80, 50, 70, 40].map((w, i) => (
            <Skeleton key={i} className="h-8" style={{ width: `${w}%` }} />
          ))}
        </div>
      )}

      {isError && (
        <Notice
          tone="negative"
          action={
            <Button size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          }
        >
          Could not load health report
        </Notice>
      )}

      {!isLoading &&
        !isError &&
        report &&
        totalCards === 0 &&
        report.uncovered_sections === 0 &&
        report.hotspot_sections.length === 0 && (
          <div className="flex items-center gap-2 text-body text-positive-fg">
            <Check size={16} />
            <span>Deck is healthy -- no issues found</span>
          </div>
        )}

      {!isLoading && !isError && report && (
        <>
          <div className="flex flex-wrap gap-2">
            <Metric value={report.orphaned} label="orphaned" tone={report.orphaned > 0 ? "caution" : "positive"} />
            <Metric value={report.mastered} label="mastered" tone="info" />
            <Metric value={report.stale} label="stale" tone={report.stale > 0 ? "caution" : "positive"} />
            <Metric
              value={report.uncovered_sections}
              label="uncovered"
              tone={report.uncovered_sections > 0 ? "negative" : "positive"}
            />
            <Metric
              value={report.hotspot_sections.length > 0 ? report.hotspot_sections[0].section_heading : "--"}
              label="hotspot"
              tone="neutral"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {report.mastered > 0 && (
              <Button onClick={() => archiveMutation.mutate()} disabled={archiveMutation.isPending}>
                {archiveMutation.isPending && <Loader2 className="animate-spin" />}
                Archive {report.mastered} mastered
              </Button>
            )}

            {report.uncovered_sections > 0 && (
              <Button variant="primary" onClick={() => fillMutation.mutate()} disabled={fillMutation.isPending}>
                {fillMutation.isPending && <Loader2 className="animate-spin" />}
                Generate for {report.uncovered_sections} uncovered section{report.uncovered_sections === 1 ? "" : "s"}
              </Button>
            )}
          </div>
        </>
      )}
    </Disclosure>
  )
}
