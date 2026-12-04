// Traces tab: Phoenix link card + live span table. Spans auto-refresh
// every 15 s (silently -- stale data stays visible if a refresh fails)
// with a manual refresh button as well.

import { useState } from "react"

import { RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SectionHeading } from "@/components/ui/heading"
import { Skeleton } from "@/components/ui/skeleton"

import { TracesCard } from "./Charts"
import {
  EmptyState,
  KindChip,
  SectionErrorCard,
  SectionSkeleton,
  StatusBadge,
  TraceDetailPanel,
} from "./SharedUI"
import { fetchPhoenixUrl, fetchTraces } from "./api"
import type { PhoenixUrl, TraceItem, TracesResponse } from "./types"
import { useSection } from "./useSection"
import { formatDuration } from "./utils"

export function TracesTab() {
  const phoenix = useSection<PhoenixUrl | null>("Phoenix URL", fetchPhoenixUrl, null, 30_000)
  const traces = useSection<TracesResponse>("Recent Traces", fetchTraces, { traces: [] }, 15_000)
  const [selectedTrace, setSelectedTrace] = useState<TraceItem | null>(null)

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2">
        {phoenix.loading ? (
          <Skeleton className="h-16 w-full rounded-lg" />
        ) : phoenix.error ? (
          <SectionErrorCard name="Phoenix status" />
        ) : (
          <TracesCard phoenix={phoenix.data} />
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading
          title="Recent spans"
          action={
            <Button variant="ghost" onClick={() => traces.reload()} title="Refresh now (auto-refreshes every 15 s)">
              <RefreshCw aria-hidden />
              Refresh
            </Button>
          }
        />
        {traces.loading ? (
          <SectionSkeleton rows={5} />
        ) : traces.error ? (
          <SectionErrorCard name="Recent Spans" />
        ) : (
          <>
            {traces.data.message && <p className="text-ui text-ink-2">{traces.data.message}</p>}
            {traces.data.traces.length === 0 ? (
              <EmptyState message="No spans yet. Ask a question or ingest a document to generate traces." />
            ) : (
              <div className="overflow-auto rounded-lg border border-hairline">
                <table className="w-full text-ui">
                  <thead>
                    <tr className="border-b border-hairline bg-sunken">
                      <th className="lum-eyebrow px-3 py-2 text-left sm:px-4">Time</th>
                      <th className="lum-eyebrow px-3 py-2 text-left sm:px-4">Operation</th>
                      {/* The kind is in the detail sheet; a phone needs the width for the name. */}
                      <th className="lum-eyebrow hidden px-4 py-2 text-left sm:table-cell">Kind</th>
                      <th className="lum-eyebrow px-3 py-2 text-right sm:px-4">Duration</th>
                      <th className="lum-eyebrow px-3 py-2 text-center sm:px-4">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {traces.data.traces.map((t) => (
                      <tr
                        key={t.span_id || `${t.trace_id}-${t.start_time}`}
                        onClick={() => setSelectedTrace(t)}
                        className="cursor-pointer border-b border-hairline last:border-0 hover:bg-hover"
                      >
                        <td
                          className="whitespace-nowrap px-3 py-2 text-caption tabular-nums text-ink-2 sm:px-4"
                          title={t.start_time ? new Date(t.start_time).toLocaleString() : undefined}
                        >
                          {t.start_time ? new Date(t.start_time).toLocaleTimeString() : "—"}
                        </td>
                        <td className="px-3 py-2 font-medium text-ink-1 sm:px-4">
                          <span className={t.parent_id ? "pl-4 text-ink-2" : ""}>{t.operation_name}</span>
                        </td>
                        <td className="hidden px-4 py-2 sm:table-cell">
                          <KindChip kind={t.span_kind ?? "UNKNOWN"} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-2 sm:px-4">
                          {formatDuration(t.duration_ms)}
                        </td>
                        <td className="px-3 py-2 text-center sm:px-4">
                          <StatusBadge status={t.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {selectedTrace && (
        <TraceDetailPanel
          trace={selectedTrace}
          phoenixUrl={phoenix.data?.enabled ? phoenix.data.url : undefined}
          onClose={() => setSelectedTrace(null)}
        />
      )}
    </div>
  )
}
