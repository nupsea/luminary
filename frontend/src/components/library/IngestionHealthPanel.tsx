import { useQuery } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"

import { apiGet } from "@/lib/apiClient"
import type { components } from "@/types/api"

type DiagnosticsResponse = components["schemas"]["DocumentDiagnostics"]

const fetchDiagnostics = (documentId: string): Promise<DiagnosticsResponse> =>
  apiGet<DiagnosticsResponse>(`/documents/${documentId}/diagnostics`)

interface IngestionHealthPanelProps {
  documentId: string
  stage: string
}

interface MetricCardProps {
  label: string
  value: number
  note?: string
}

function MetricCard({ label, value, note }: MetricCardProps) {
  return (
    <div className="rounded-lg border border-hairline bg-raised p-3">
      <p className="text-caption text-ink-2">{label}</p>
      <p className="text-h2 font-semibold tabular-nums text-ink-1">{value}</p>
      {note && <p className="text-caption text-ink-2">{note}</p>}
    </div>
  )
}

// Entities come from a sample of a long document's chunks; say so beside the count.
function entityCoverageNote(data: DiagnosticsResponse): string | undefined {
  const scanned = data.entity_chunks_scanned
  if (scanned == null || scanned >= data.chunk_count) return undefined
  return `from ${scanned.toLocaleString()} of ${data.chunk_count.toLocaleString()} chunks`
}

function healthBadge(data: DiagnosticsResponse): React.ReactElement {
  const counts = [
    data.chunk_count,
    data.fts_count,
    data.vector_count,
    data.entity_count,
    data.edge_count,
  ]
  const allZero = counts.every((c) => c === 0)
  const anyZero = counts.some((c) => c === 0)

  if (allZero) return <Badge variant="negative">Empty — ingestion may have failed</Badge>
  if (anyZero) return <Badge variant="caution">Partial</Badge>
  return <Badge variant="positive">Healthy</Badge>
}

export function IngestionHealthPanel({ documentId, stage }: IngestionHealthPanelProps) {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["diagnostics", documentId],
    queryFn: () => fetchDiagnostics(documentId),
    // staleTime=0 means always re-fetch on mount so counts reflect latest state.
    staleTime: 0,
    // Only fetch when ingestion is complete.
    enabled: stage === "complete",
  })

  if (stage !== "complete") {
    return (
      <div className="text-caption text-ink-2">Ingestion in progress...</div>
    )
  }

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
    )
  }

  if (isError || !data) {
    return (
      <Notice
        className="text-caption"
        action={<Button onClick={() => void refetch()} className="h-6 px-2 text-caption">Retry</Button>}
      >
        Could not load ingestion health
      </Notice>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <MetricCard label="Chunks" value={data.chunk_count} />
        <MetricCard label="Keyword Index" value={data.fts_count} />
        <MetricCard label="Vectors" value={data.vector_count} />
        <MetricCard
          label="Entities"
          value={data.entity_count}
          note={entityCoverageNote(data)}
        />
        <MetricCard label="Co-occurrences" value={data.edge_count} />
      </div>
      <div>{healthBadge(data)}</div>
    </div>
  )
}
