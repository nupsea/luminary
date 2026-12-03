// Where each unit of work actually runs, read from GET /settings/llm/routing.
//
// The mode cards above this say "Cloud for chat; Ollama for background tasks",
// which is a promise. This is the same claim as a list a user can check: every
// row names the model that will serve it, and the rows that cannot move say why
// they cannot. Nothing here is written down in this file -- a hardcoded table
// would keep reassuring the reader after a route moved.
//
// With a `preview`, it renders an unsaved choice as the backend would resolve it;
// the caller labels it as unsaved, so it is never read as what is running.

import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Ban, Cloud, HardDrive, Lock } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { egressSummary, fetchRouting, type RoutingPreview, type WorkRoutingItem } from "@/lib/llmRouting"

function EngineChip({ item }: { item: WorkRoutingItem }) {
  // A refused row names a local model this host will not run, so "This machine"
  // would state the opposite of what happens.
  if (item.refused_reason) {
    return (
      <Badge variant="caution" className="shrink-0">
        <Ban aria-hidden className="size-3" />
        Not run
      </Badge>
    )
  }
  const Icon = item.on_device ? (item.routable ? HardDrive : Lock) : Cloud
  return (
    <Badge variant={item.on_device ? "positive" : "info"} className="shrink-0">
      <Icon aria-hidden className="size-3" />
      {item.on_device ? "This machine" : "Cloud"}
    </Badge>
  )
}

function Row({ item }: { item: WorkRoutingItem }) {
  return (
    <li className="flex flex-col gap-1 py-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-ui font-medium text-ink-1">{item.label}</span>
        <EngineChip item={item} />
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="break-all font-mono text-caption text-ink-2">
          {/* A null model is not "none" -- there is no model in this row at all. */}
          {item.model ?? "no model involved"}
        </span>
        {!item.routable && <span className="lum-eyebrow shrink-0 text-ink-3">always local</span>}
      </div>
      {item.refused_reason ? (
        <p className="text-caption text-caution-fg">{item.refused_reason}</p>
      ) : (
        item.fallback_reason && <p className="text-caption text-caution-fg">Falling back: {item.fallback_reason}</p>
      )}
    </li>
  )
}

export function RoutingTable({ preview }: { preview?: RoutingPreview }) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["llm-routing", preview ?? null],
    queryFn: () => fetchRouting(preview),
    placeholderData: keepPreviousData,
  })

  if (isLoading) {
    return <Skeleton className="h-56 w-full" />
  }

  if (isError || !data) {
    return (
      <Notice
        tone="negative"
        action={
          <Button variant="ghost" onClick={() => void refetch()}>
            Try again
          </Button>
        }
      >
        Could not read where your work is running.
      </Notice>
    )
  }

  if (data.work.length === 0) {
    return <p className="rounded-md border border-hairline p-3 text-caption text-ink-2">No work routing to show yet.</p>
  }

  return (
    <div className="rounded-lg border border-hairline px-3 pb-3">
      <ul className="mb-3 divide-y divide-hairline">
        {data.work.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
      <p className="text-caption text-ink-2">{egressSummary(data)}</p>
    </div>
  )
}
