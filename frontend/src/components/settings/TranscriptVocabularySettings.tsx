import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPut } from "@/lib/apiClient"
import { parseTerms } from "@/lib/transcriptVocabulary"

interface TranscriptVocabulary {
  terms: string[]
}

const QUERY_KEY = ["transcript-vocabulary"]

export function TranscriptVocabularySettings() {
  const queryClient = useQueryClient()
  // null = untouched; the stored list shows until the learner edits it.
  const [draft, setDraft] = useState<string | null>(null)
  const { data, isLoading, error } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => apiGet<TranscriptVocabulary>("/settings/transcript-vocabulary"),
    staleTime: 60_000,
  })
  const mutation = useMutation({
    mutationFn: (terms: string[]) =>
      apiPut<TranscriptVocabulary>("/settings/transcript-vocabulary", { terms }),
    onSuccess: (fresh) => {
      queryClient.setQueryData(QUERY_KEY, fresh)
      setDraft(null)
      toast.success("Vocabulary saved")
    },
    onError: () => toast.error("Could not save the vocabulary"),
  })

  const stored = data?.terms ?? []
  const text = draft ?? stored.join("\n")
  const changed = draft !== null && parseTerms(draft).join("\n") !== stored.join("\n")

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="flex min-h-7 items-center text-title font-semibold text-ink-1">Transcript vocabulary</h3>
        <p className="text-caption text-ink-2">
          Names and terms speech recognition gets wrong, one per line ("LanceDB", "Kimi K3").
          Every audio or video import is checked against them. Fixing a term in a transcript adds it
          here.
        </p>
      </div>
      {isLoading && <Skeleton className="h-24 w-full" />}
      {error && <Notice tone="negative">Could not load the vocabulary.</Notice>}
      {!isLoading && !error && (
        <>
          <Textarea
            value={text}
            onChange={(e) => setDraft(e.target.value)}
            rows={5}
            placeholder="No terms yet"
            aria-label="Transcript vocabulary, one term per line"
            className="resize-y"
          />
          <div className="flex items-center justify-between">
            <span className="text-caption text-ink-2">
              {stored.length === 0 ? "No terms yet" : `${stored.length} saved`}
            </span>
            <Button
              variant="primary"
              onClick={() => draft !== null && mutation.mutate(parseTerms(draft))}
              disabled={!changed || mutation.isPending}
            >
              Save
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
