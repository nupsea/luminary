// Small shared UI primitives for the Monitoring page: status pills,
// section error / empty / skeleton states, span-kind chips, and the
// trace detail drawer. Each is pure presentation.

import { Component, type ReactNode } from "react"

import { ExternalLink } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Eyebrow } from "@/components/ui/heading"
import { Notice } from "@/components/ui/notice"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"

import { logger } from "@/lib/logger"

import type { MonitoringOverview, TraceItem } from "./types"
import { formatDuration } from "./utils"

// A rendering bug in one panel must degrade that panel, not unmount
// the page (invariant I-10: no blank panels).
export class PanelErrorBoundary extends Component<
  { name: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    logger.warn("[Monitoring] panel crashed", this.props.name, error)
  }

  render() {
    if (this.state.failed) return <SectionErrorCard name={this.props.name} />
    return this.props.children
  }
}

function StatusBadge({ status }: { status: string }) {
  const variant = status === "error" ? "negative" : status === "ok" ? "positive" : "neutral"
  return <Badge variant={variant}>{status || "unset"}</Badge>
}

/** Span kinds are labels, not states: one neutral chip, the name does the work. */
export function KindChip({ kind }: { kind: string }) {
  return <Badge className="font-mono">{kind}</Badge>
}

export type PillState = "online" | "offline" | "disabled"

const PILL: Record<PillState, { dot: string; text: string; caption: string }> = {
  online: { dot: "bg-positive", text: "text-positive-fg", caption: "Online" },
  offline: { dot: "bg-negative", text: "text-negative-fg", caption: "Offline" },
  disabled: { dot: "bg-ink-3", text: "text-ink-2", caption: "Disabled" },
}

/** A deliberately disabled tracer is neutral, not an alarming "Offline". */
export function phoenixPill(overview: MonitoringOverview | null | undefined): PillState {
  if (!overview?.phoenix_configured) return "disabled"
  return overview.phoenix_running ? "online" : "offline"
}

export function StatusPill({ state, label, detail }: { state: PillState; label: string; detail?: string }) {
  const p = PILL[state]
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-hairline bg-raised p-3" title={detail}>
      <div className="flex items-center gap-2">
        <span className={`inline-block size-2 shrink-0 rounded-full ${p.dot}`} />
        <span className={`text-ui font-semibold ${p.text}`}>{p.caption}</span>
      </div>
      <span className="text-caption text-ink-2">{label}</span>
    </div>
  )
}

export function StatCard({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-hairline bg-raised px-3 py-2.5 sm:px-4 sm:py-3">
      <span className="text-title font-semibold tabular-nums text-ink-1">{value}</span>
      <span className="text-caption text-ink-2">{label}</span>
    </div>
  )
}

export function EmptyState({ message }: { message: string }) {
  return (
    <p className="flex min-h-16 items-center justify-center rounded-lg border border-dashed border-hairline px-4 py-3 text-center text-ui text-ink-2">
      {message}
    </p>
  )
}

export function SectionErrorCard({ name }: { name: string }) {
  return <Notice tone="negative">Could not load {name}.</Notice>
}

export function SectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  )
}

export function MetricCardSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <Skeleton key={i} className="h-16 w-full rounded-lg" />
      ))}
    </div>
  )
}

/** Recent spans, newest first; a row opens its detail sheet. */
export function SpanTable({ traces, onSelect }: { traces: TraceItem[]; onSelect: (t: TraceItem) => void }) {
  return (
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
          {traces.map((t) => (
            <tr
              key={t.span_id || `${t.trace_id}-${t.start_time}`}
              onClick={() => onSelect(t)}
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
  )
}

/** Documents still moving through ingestion, with their current stage. */
export function IngestionList({ docs }: { docs: { id: string; title: string; stage: string }[] }) {
  if (docs.length === 0) return <EmptyState message="No documents currently ingesting." />
  return (
    <ul className="divide-y divide-hairline rounded-lg border border-hairline">
      {docs.map((doc) => (
        <li key={doc.id} className="flex items-center justify-between gap-3 px-4 py-2">
          <span className="min-w-0 truncate text-ui font-medium text-ink-1">{doc.title}</span>
          <Badge variant="caution" className="shrink-0">{doc.stage}</Badge>
        </li>
      ))}
    </ul>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-ink-2">{label}</dt>
      <dd className="min-w-0 break-all text-right text-ink-1">{children}</dd>
    </div>
  )
}

export function TraceDetailPanel({
  trace,
  phoenixUrl,
  onClose,
}: {
  trace: TraceItem
  phoenixUrl?: string
  onClose: () => void
}) {
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-lg">
        <SheetHeader className="border-b border-hairline px-4 py-3">
          <SheetTitle>Span details</SheetTitle>
          <SheetDescription className="sr-only">Timing, status and attributes of one traced span.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-4 overflow-auto p-4">
          {phoenixUrl && (
            <a
              href={phoenixUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 self-start text-ui font-medium text-ink-2 hover:text-ink-1"
            >
              <ExternalLink aria-hidden className="size-3.5" />
              Open in Phoenix
            </a>
          )}
          <dl className="flex flex-col gap-1.5 text-ui">
            <DetailRow label="Operation">{trace.operation_name}</DetailRow>
            <DetailRow label="Kind">
              <KindChip kind={trace.span_kind ?? "UNKNOWN"} />
            </DetailRow>
            <DetailRow label="Span ID">
              <span className="font-mono text-caption">{trace.span_id}</span>
            </DetailRow>
            <DetailRow label="Trace ID">
              <span className="font-mono text-caption">{trace.trace_id}</span>
            </DetailRow>
            {trace.parent_id && (
              <DetailRow label="Parent span">
                <span className="font-mono text-caption">{trace.parent_id}</span>
              </DetailRow>
            )}
            <DetailRow label="Duration">
              <span className="tabular-nums">{trace.duration_ms.toFixed(1)} ms</span>
            </DetailRow>
            <DetailRow label="Status">
              <StatusBadge status={trace.status} />
            </DetailRow>
            {trace.status_message ? (
              <DetailRow label="Message">
                <span className="text-caption text-negative-fg">{trace.status_message}</span>
              </DetailRow>
            ) : null}
            <DetailRow label="Start time">
              {trace.start_time ? new Date(trace.start_time).toLocaleString() : "—"}
            </DetailRow>
          </dl>
          <div className="flex flex-col gap-1.5">
            <Eyebrow>Attributes</Eyebrow>
            <pre className="overflow-auto rounded-md border border-hairline bg-sunken p-3 font-mono text-caption text-ink-1">
              {JSON.stringify(trace.attributes, null, 2)}
            </pre>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
