import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useMutation } from "@tanstack/react-query"
import { AlertTriangle, ArrowLeft, Loader2, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { apiDelete } from "@/lib/apiClient"
import { fetchIngestionStatus, type IngestionStatus } from "@/lib/ingestionApi"
import { pauseNote, stageLabel } from "@/lib/ingestionStatus"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Progress } from "@/components/ui/progress"

interface IngestingPlaceholderProps {
  documentId: string
  title: string
  /** Initial stage from the cached document list, used until the first poll lands. */
  initialStage?: string
  onBack: () => void
}

const deleteDocument = (documentId: string): Promise<void> =>
  apiDelete(`/documents/${documentId}`)

/**
 * Stand-in for DocumentReader while a document is mid-ingestion or has errored.
 *
 * Polls the per-doc status endpoint every 2s. When the doc reaches `complete`
 * it invalidates queries so the parent's cached list refreshes; the parent
 * (Learning.tsx) re-evaluates the readiness gate and swaps in DocumentReader.
 *
 * "Cancel & delete" hits DELETE /documents/{id}, which now cancels the
 * in-flight ingestion task on the backend before tearing down rows.
 */
export function IngestingPlaceholder({
  documentId,
  title,
  initialStage = "parsing",
  onBack,
}: IngestingPlaceholderProps) {
  const queryClient = useQueryClient()
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const { data: status } = useQuery<IngestionStatus>({
    queryKey: ["documents", documentId, "status"],
    queryFn: () => fetchIngestionStatus(documentId),
    refetchInterval: (query) => {
      const stage = query.state.data?.stage
      return stage === "complete" || stage === "error" ? false : 2000
    },
    initialData: {
      stage: initialStage,
      progress_pct: 0,
      done: false,
      paused_for_interaction: false,
      error_message: null,
    },
  })

  const stage = status?.stage ?? initialStage
  const progress = status?.progress_pct ?? 0
  const isErrored = stage === "error"
  const isComplete = stage === "complete"

  // When ingestion completes, invalidate the documents list so the parent
  // gate picks up the new readiness on its next render.
  useEffect(() => {
    if (isComplete) {
      void queryClient.invalidateQueries({ queryKey: ["documents"] })
      void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
      void queryClient.invalidateQueries({ queryKey: ["document", documentId] })
    }
  }, [isComplete, documentId, queryClient])

  const deleteMutation = useMutation({
    mutationFn: () => deleteDocument(documentId),
    onSuccess: () => {
      toast.success(`Deleted "${title}"`)
      void queryClient.invalidateQueries({ queryKey: ["documents"] })
      void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
      onBack()
    },
    onError: () => {
      toast.error("Failed to delete document")
    },
  })

  const label = stageLabel(stage, progress, status?.stage_pct)
  const paused = pauseNote({
    stage,
    paused_for_interaction: status?.paused_for_interaction ?? false,
  })

  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 p-6">
      <div className="flex w-full max-w-lg flex-col gap-5 rounded-xl border border-hairline bg-raised p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="lum-eyebrow">{isErrored ? "Ingestion failed" : "Preparing document"}</p>
            <h2 className="mt-1 truncate text-title font-semibold text-ink-1">{title}</h2>
          </div>
          {isErrored ? (
            <AlertTriangle aria-hidden className="size-5 shrink-0 text-negative" />
          ) : (
            <Loader2 aria-hidden className="size-5 shrink-0 animate-spin text-ink-2" />
          )}
        </div>

        {isErrored ? (
          <Notice tone="negative">
            {status?.error_message ?? "The ingestion pipeline did not finish. You can delete and retry."}
          </Notice>
        ) : (
          <>
            <Progress value={progress} />
            <div className="flex items-center justify-between text-body">
              <span className="text-ink-1">{label}</span>
              <span className="text-caption tabular-nums text-ink-2">{progress}%</span>
            </div>
            {paused ? <Notice className="text-caption">{paused}</Notice> : null}
            <p className="text-caption text-ink-2">
              Learning features (Study, Visualize, Chat, flashcards, search) become available once
              ingestion completes. You can keep using the rest of Luminary while this runs.
            </p>
          </>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button onClick={onBack} className="gap-1.5">
            <ArrowLeft aria-hidden />
            Back to library
          </Button>
          {confirmingDelete ? (
            <>
              <span className="text-caption text-ink-2">
                {isErrored ? "Delete?" : "Cancel ingestion and delete?"}
              </span>
              <Button variant="danger" onClick={() => deleteMutation.mutate()} disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? "Deleting…" : "Confirm delete"}
              </Button>
              <Button onClick={() => setConfirmingDelete(false)}>Keep</Button>
            </>
          ) : (
            <Button onClick={() => setConfirmingDelete(true)} className="gap-1.5 text-negative-fg hover:border-negative/40">
              <Trash2 aria-hidden />
              {isErrored ? "Delete" : "Cancel & delete"}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
