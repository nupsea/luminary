import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"

import { claimLocus, claimToCitation, droppedClaimsNote, excerptForDisplay } from "@/lib/brief"
import { apiGet, apiPost } from "@/lib/apiClient"
import type { SourceCitation } from "@/lib/citationUtils"
import type { components } from "@/types/api"

type BriefResponse = components["schemas"]["BriefResponse"]

interface BriefSectionProps {
  documentId: string
  documentTitle: string
  /** Moves the reading pane to the passage; false when it is not in this document. */
  onRevealCitation?: (citation: SourceCitation) => boolean
}

export function BriefSection({ documentId, documentTitle, onRevealCitation }: BriefSectionProps) {
  const queryClient = useQueryClient()
  const queryKey = ["brief", documentId]
  const { data, isLoading, isError } = useQuery({
    queryKey,
    queryFn: () => apiGet<BriefResponse>(`/summarize/${documentId}/brief`),
  })
  const generate = useMutation({
    mutationFn: () => apiPost<BriefResponse>(`/summarize/${documentId}/brief`, {}),
    onSuccess: (response) => queryClient.setQueryData(queryKey, response),
  })

  const brief = data?.brief ?? null

  return (
    <section className="mb-6 border-b border-border pb-5">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        What this document says
      </h3>

      {isLoading ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-4 w-11/12 animate-pulse rounded bg-muted" />
          <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
          <div className="h-3 w-3/5 animate-pulse rounded bg-muted" />
        </div>
      ) : isError ? (
        <p className="text-sm text-destructive">Could not load the brief.</p>
      ) : !brief ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {generate.isSuccess
              ? "No brief could be written from this document."
              : "No brief yet."}
          </p>
          {generate.isError && (
            <p className="text-xs text-destructive">Writing the brief failed. Is the model running?</p>
          )}
          <button
            onClick={() => generate.mutate()}
            disabled={generate.isPending}
            className="flex items-center gap-1.5 self-start rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
          >
            {generate.isPending && <Loader2 size={12} className="animate-spin" />}
            {generate.isPending ? "Writing brief..." : "Write a brief"}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {brief.thesis && <p className="text-sm font-medium text-foreground">{brief.thesis}</p>}
          {brief.claims.length === 0 ? (
            // Not "named no passage": a point that only repeated its quote named one
            // and is left out too. The note below says which it was.
            <p className="text-sm text-muted-foreground">No points were kept for this brief.</p>
          ) : (
            <ol className="space-y-3">
              {brief.claims.map((claim) => {
                const locus = claimLocus(claim)
                return (
                  <li key={claim.chunk_id + claim.text} className="text-sm">
                    <p className="text-foreground">{claim.text}</p>
                    <blockquote className="mt-1 border-l-2 border-border pl-2 text-xs text-muted-foreground">
                      {excerptForDisplay(claim.excerpt)}
                    </blockquote>
                    {onRevealCitation && (
                      <button
                        onClick={() =>
                          onRevealCitation(claimToCitation(claim, documentId, documentTitle))
                        }
                        className="mt-1 text-xs text-primary hover:underline"
                      >
                        {locus ? `Show passage · ${locus}` : "Show passage"}
                      </button>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
          {droppedClaimsNote(brief) && (
            <p className="text-xs text-muted-foreground">{droppedClaimsNote(brief)}</p>
          )}
          {/* True by construction, and nothing more: a quote from the named
              passage is not a check that the passage supports the claim. */}
          <p className="text-[11px] text-muted-foreground">
            Each quote is taken word for word from the passage its claim names.
          </p>
        </div>
      )}
    </section>
  )
}
