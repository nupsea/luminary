// Full-text search panel with kind filter chips and grouped
// document hits. Owns its debounced query + filter state internally; the
// parent only provides the raw query string and a click callback.

import { FileText } from "lucide-react"
import { useEffect, useState } from "react"

import { KIND_ICONS, KIND_LABELS } from "@/components/library/utils"
import { humanizeTitle } from "@/lib/humanizeTitle"
import type { DocumentKind } from "@/components/library/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { useDebounce } from "@/hooks/useDebounce"

import { fetchSearch } from "./api"
import type { DocumentGroup } from "./types"

const ALL_KINDS: DocumentKind[] = [
  "book",
  "technical",
  "paper",
  "conversation",
  "notes",
  "audio",
  "video",
  "code",
]

interface SearchPanelProps {
  query: string
  onDocumentClick: (id: string) => void
}

export function SearchPanel({ query, onDocumentClick }: SearchPanelProps) {
  const [filterTypes, setFilterTypes] = useState<Set<DocumentKind>>(new Set())
  const [groups, setGroups] = useState<DocumentGroup[]>([])
  const [loading, setLoading] = useState(false)
  const debouncedQuery = useDebounce(query, 300)

  useEffect(() => {
    if (!debouncedQuery.trim()) {
      setGroups([])
      return
    }
    let cancelled = false
    setLoading(true)
    fetchSearch(debouncedQuery, [...filterTypes].join(","))
      .then((data) => {
        if (!cancelled) setGroups(data)
      })
      .catch(() => {
        if (!cancelled) setGroups([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [debouncedQuery, filterTypes])

  function toggleType(ct: DocumentKind) {
    setFilterTypes((prev) => {
      const next = new Set(prev)
      if (next.has(ct)) next.delete(ct)
      else next.add(ct)
      return next
    })
  }

  const totalMatches = groups.reduce((n, g) => n + g.matches.length, 0)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5">
        {ALL_KINDS.map((ct) => {
          const Icon = KIND_ICONS[ct] || FileText
          return (
            <Chip key={ct} selected={filterTypes.has(ct)} onClick={() => toggleType(ct)}>
              <Icon aria-hidden />
              {KIND_LABELS[ct]}
            </Chip>
          )
        })}
      </div>

      {loading && <p className="py-6 text-center text-body text-ink-2">Searching...</p>}

      {!loading && debouncedQuery && groups.length === 0 && (
        <p className="py-16 text-center text-body text-ink-2">No results for &quot;{debouncedQuery}&quot;</p>
      )}

      {!loading && groups.length > 0 && (
        <>
          <p className="text-caption text-ink-2">
            {totalMatches} match{totalMatches !== 1 ? "es" : ""} across {groups.length}{" "}
            document{groups.length !== 1 ? "s" : ""}
          </p>
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <div key={group.document_id} className="overflow-hidden rounded-xl border border-hairline bg-raised">
                <Button
                  variant="ghost"
                  onClick={() => onDocumentClick(group.document_id)}
                  className="h-auto w-full justify-start gap-2 whitespace-normal rounded-none p-3 text-left text-body text-ink-1"
                >
                  <FileText aria-hidden className="text-ink-3" />
                  <span className="font-medium">{humanizeTitle(group.document_title)}</span>
                  <Badge variant="neutral" className="ml-auto">
                    {KIND_LABELS[group.kind as DocumentKind] ?? group.kind}
                  </Badge>
                </Button>
                <div className="divide-y divide-hairline border-t border-hairline">
                  {group.matches.map((match) => (
                    <Button
                      key={match.chunk_id}
                      variant="ghost"
                      onClick={() => onDocumentClick(match.document_id)}
                      className="h-auto w-full flex-col items-stretch gap-1 whitespace-normal rounded-none px-4 py-2 text-left font-normal"
                    >
                      <span className="flex items-center gap-2 text-caption text-ink-2">
                        <span>{match.section_heading || "Untitled section"}</span>
                        {match.page > 0 && <span>· p.{match.page}</span>}
                        <span className="ml-auto tabular-nums">{(match.relevance_score * 100).toFixed(0)}%</span>
                      </span>
                      <span className="line-clamp-2 text-caption text-ink-1">{match.text_excerpt}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
