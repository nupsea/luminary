// Two-phase suggestion pills: instant cached chips first, then LLM refresh in background.

import { useQuery, useQueryClient } from "@tanstack/react-query"

import { Skeleton } from "@/components/ui/skeleton"

import { fetchCachedSuggestions, fetchSuggestions, markSuggestionAsked } from "./api"
import type { SuggestionsResponse } from "./types"

interface SuggestionPillsProps {
  documentId: string | null
  onSuggest: (text: string) => void
}

export function SuggestionPills({ documentId, onSuggest }: SuggestionPillsProps) {
  const qc = useQueryClient()

  const { data: cached } = useQuery<SuggestionsResponse>({
    queryKey: ["chat-suggestions-cached", documentId],
    queryFn: () => fetchCachedSuggestions(documentId),
    staleTime: 30_000,
  })

  const { data: fresh } = useQuery<SuggestionsResponse>({
    queryKey: ["chat-suggestions", documentId],
    queryFn: async () => {
      const data = await fetchSuggestions(documentId)
      qc.setQueryData(["chat-suggestions-cached", documentId], data)
      return data
    },
    staleTime: 0,
  })

  const data = fresh ?? cached
  const hasSuggestions = data && data.suggestions.length > 0
  const isInitialLoading = !cached && !fresh

  if (isInitialLoading) {
    return (
      <div className="flex flex-wrap gap-2 border-t border-hairline px-3 py-3 sm:px-6">
        <Skeleton className="h-7 w-40 rounded-full" />
        <Skeleton className="h-7 w-40 rounded-full" />
      </div>
    )
  }
  if (!hasSuggestions) return null

  // Below `sm` the suggestions scroll in one row, so they never push the composer off screen.
  return (
    <div className="flex gap-2 border-t border-hairline px-3 py-3 max-sm:overflow-x-auto sm:flex-wrap sm:px-6">
      {data.suggestions.map((s) => (
        <button
          key={s.id || s.text}
          type="button"
          onClick={() => {
            if (s.id) markSuggestionAsked(s.id)
            onSuggest(s.text)
          }}
          title={s.text}
          className="shrink-0 rounded-lg border border-hairline bg-raised px-3 py-1.5 text-left text-ui text-ink-1 transition-colors hover:border-line-strong hover:bg-hover max-sm:w-64 sm:max-w-full sm:shrink sm:whitespace-normal sm:break-words"
        >
          {s.text}
        </button>
      ))}
    </div>
  )
}
