// DeckHealthPanel -- Bloom's taxonomy coverage audit.
//
// Collapsible panel showing the document's flashcards bucketed by
// Bloom level (1..6), a coverage score badge, a per-section gap
// list, and a "Fill Bloom Gaps" mutation. Owns its own
// fetch/mutation; only the documentId comes in as a prop.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, Loader2 } from "lucide-react"
import { Bar, BarChart, Cell, ResponsiveContainer, XAxis, YAxis } from "recharts"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CHART_TICK, ChartTooltip } from "@/components/ui/chart-tooltip"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPost } from "@/lib/apiClient"
import { cn } from "@/lib/utils"

import { Disclosure } from "./Disclosure"
import type { CoverageReport } from "./types"
import { bloomBarFill, coverageTone } from "./utils"

const fetchAudit = (documentId: string): Promise<CoverageReport> =>
  apiGet<CoverageReport>(`/flashcards/audit/${documentId}`)

const fillAuditGaps = (documentId: string): Promise<{ created: number }> =>
  apiPost<{ created: number }>(`/flashcards/audit/${documentId}/fill`)

interface DeckHealthPanelProps {
  documentId: string
}

export function DeckHealthPanel({ documentId }: DeckHealthPanelProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [gapsOpen, setGapsOpen] = useState(false)
  const qc = useQueryClient()

  const { data: report, isLoading, isError, refetch } = useQuery<CoverageReport, Error>({
    queryKey: ["audit", documentId],
    queryFn: () => fetchAudit(documentId),
    staleTime: 30_000,
    enabled: isOpen,
  })

  const fillMutation = useMutation({
    mutationFn: () => fillAuditGaps(documentId),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["audit", documentId] })
      toast.success(`Created ${data.created} new Bloom gap cards`)
    },
    onError: () => {
      toast.error("Failed to fill Bloom gaps")
    },
  })

  const chartData = report
    ? [1, 2, 3, 4, 5, 6].map((level) => ({
        name: `L${level}`,
        count: report.by_bloom_level[String(level)] ?? 0,
        fill: bloomBarFill(level),
      }))
    : []

  return (
    <Disclosure title="Deck Health" open={isOpen} onToggle={() => setIsOpen((v) => !v)}>
      {isLoading && (
        <div className="flex flex-col gap-2" aria-label="Loading deck health">
          {[40, 70, 55, 30, 20, 15].map((w, i) => (
            <Skeleton key={i} className="h-5" style={{ width: `${w}%` }} />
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
          Could not load deck health
        </Notice>
      )}

      {!isLoading && !isError && report && report.total_cards === 0 && (
        <p className="text-body text-ink-2">No flashcards yet -- generate some to see Bloom distribution.</p>
      )}

      {!isLoading && !isError && report && report.total_cards > 0 && (
        <>
          <div className="flex items-center gap-3">
            <span className="text-body text-ink-2">Coverage score</span>
            <Badge variant={coverageTone(report.coverage_score)} className="tabular-nums">
              {Math.round(report.coverage_score * 100)}%
            </Badge>
          </div>

          <div className="h-40 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
                <XAxis dataKey="name" tick={CHART_TICK} />
                <YAxis tick={CHART_TICK} allowDecimals={false} />
                <ChartTooltip formatter={(value) => [value ?? 0, "Cards"]} />
                <Bar dataKey="count" radius={[3, 3, 0, 0]}>
                  {chartData.map((entry, index) => (
                    <Cell key={`bar-${index}`} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          {report.gaps.length > 0 && (
            <Button
              variant="primary"
              onClick={() => fillMutation.mutate()}
              disabled={fillMutation.isPending}
              className="self-start"
            >
              {fillMutation.isPending && <Loader2 className="animate-spin" />}
              Fill Bloom Gaps
            </Button>
          )}

          {report.gaps.length > 0 && (
            <div className="flex flex-col gap-1">
              <Button
                variant="ghost"
                aria-expanded={gapsOpen}
                onClick={() => setGapsOpen((v) => !v)}
                className="h-auto self-start px-0 py-0 text-caption hover:bg-transparent"
              >
                <ChevronDown className={cn("transition-transform", gapsOpen && "rotate-180")} />
                {report.gaps.length} section{report.gaps.length > 1 ? "s" : ""} missing L3+ cards
              </Button>
              {gapsOpen && (
                <ul className="ml-4 flex flex-col gap-1">
                  {report.gaps.map((gap) => (
                    <li key={gap.section_id} className="text-caption text-ink-2">
                      <span className="font-medium text-ink-1">{gap.section_heading}</span>
                      {" — missing L"}
                      {gap.missing_bloom_levels.join(", L")}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {report.gaps.length === 0 && (
            <p className="text-caption text-positive-fg">All sections have L3+ cards -- good coverage!</p>
          )}
        </>
      )}
    </Disclosure>
  )
}
