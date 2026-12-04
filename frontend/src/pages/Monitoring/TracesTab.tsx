// Traces tab: Phoenix link card + live span table. Spans auto-refresh
// every 15 s (silently -- stale data stays visible if a refresh fails)
// with a manual refresh button as well.

import { useState } from "react"

import { RefreshCw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { SectionHeading } from "@/components/ui/heading"
import { Skeleton } from "@/components/ui/skeleton"

import { TracesCard } from "./Charts"
import { EmptyState, SectionErrorCard, SectionSkeleton, SpanTable, TraceDetailPanel } from "./SharedUI"
import { fetchPhoenixUrl, fetchTraces } from "./api"
import type { PhoenixUrl, TraceItem, TracesResponse } from "./types"
import { useSection } from "./useSection"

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
              <SpanTable traces={traces.data.traces} onSelect={setSelectedTrace} />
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
