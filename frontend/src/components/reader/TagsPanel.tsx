import { Check, Pencil, Search, X } from "lucide-react"
import { useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { apiGet, apiPatch } from "@/lib/apiClient"
import { cn } from "@/lib/utils"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"

const CHIP_ICON = "size-5 [&_svg]:size-3"

interface DocTagsResponse {
  id: string
  tags: string[]
}

interface TagsPanelProps {
  documentId: string
}

const DOC_SEARCH_EVENT = "luminary:doc-search"

function dispatchDocSearch(query: string) {
  if (!query) return
  window.dispatchEvent(new CustomEvent(DOC_SEARCH_EVENT, { detail: { query } }))
}

function unslug(slug: string): string {
  // Best-effort surface form for in-doc search: 'data-lakehouse' -> 'data lakehouse'.
  // The slug lost casing during normalization; FTS5 is case-insensitive so
  // this works for most documents. Hierarchical tags ('science/biology')
  // search on the leaf to maximise match likelihood.
  const leaf = slug.split("/").pop() ?? slug
  return leaf.replace(/-/g, " ")
}

export function TagsPanel({ documentId }: TagsPanelProps) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState("")
  const [adding, setAdding] = useState(false)
  const [newTag, setNewTag] = useState("")
  // Two-step delete: first × click arms the chip, second confirms. Clicking
  // any other chip or pressing Esc resets. We hold one tag at a time --
  // batching deletes wasn't asked for.
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["doc-detail-tags", documentId],
    queryFn: () => apiGet<DocTagsResponse>(`/documents/${documentId}`),
    staleTime: 30_000,
  })

  const tags = useMemo(() => data?.tags ?? [], [data])
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return tags
    return tags.filter((t) => t.includes(q))
  }, [tags, filter])

  const patchTags = useMutation({
    mutationFn: (next: string[]) =>
      apiPatch<DocTagsResponse>(`/documents/${documentId}/tags`, { tags: next }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["doc-detail-tags", documentId] })
      void qc.invalidateQueries({ queryKey: ["documents"] })
      void qc.invalidateQueries({ queryKey: ["tags"] })
    },
  })

  function addTag() {
    const t = newTag.trim().toLowerCase()
    if (!t) {
      setAdding(false)
      return
    }
    if (!tags.includes(t)) {
      patchTags.mutate([...tags, t])
    }
    setNewTag("")
    setAdding(false)
  }

  function requestRemove(tag: string) {
    setPendingDelete(tag)
  }

  function confirmRemove(tag: string) {
    patchTags.mutate(tags.filter((t) => t !== tag))
    setPendingDelete(null)
  }

  function cancelRemove() {
    setPendingDelete(null)
  }

  // Esc anywhere in the panel cancels a pending delete.
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && pendingDelete) {
      cancelRemove()
    }
  }

  if (isLoading) {
    return (
      <p className="text-sm text-muted-foreground">Loading tags…</p>
    )
  }
  if (isError) {
    return (
      <Notice
        className="text-caption"
        action={<Button onClick={() => void refetch()} className="h-6 px-2 text-caption">Retry</Button>}
      >
        Could not load tags.
      </Notice>
    )
  }

  return (
    <div className="flex h-full flex-col gap-3" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search aria-hidden size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Filter ${tags.length} tag${tags.length === 1 ? "" : "s"}…`}
            aria-label="Filter tags"
            className="h-7 w-full rounded-md border border-hairline bg-raised pl-7 pr-2 text-caption text-ink-1 placeholder:text-ink-3 focus:border-focus focus:outline-none"
          />
        </div>
        {!adding ? (
          <Button onClick={() => setAdding(true)} title="Add a manual tag" className="h-7 gap-1 px-2 text-caption [&_svg]:size-3">
            <Pencil aria-hidden />
            Add
          </Button>
        ) : (
          <div className="flex items-center gap-1">
            <input
              autoFocus
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") addTag()
                if (e.key === "Escape") {
                  setAdding(false)
                  setNewTag("")
                }
              }}
              onBlur={addTag}
              placeholder="new tag…"
              aria-label="New tag"
              className="h-7 w-32 rounded-md border border-focus bg-raised px-1.5 text-caption text-ink-1 focus:outline-none"
            />
            <IconButton label="Add tag" tooltip={false} onClick={addTag} className={CHIP_ICON}>
              <Check />
            </IconButton>
          </div>
        )}
      </div>

      {tags.length === 0 ? (
        <p className="text-xs text-muted-foreground">No tags yet. Tags get added during ingestion; use Add to set one manually.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5 overflow-y-auto">
          {visible.map((tag) => {
            const armed = pendingDelete === tag
            return (
              <span
                key={tag}
                className={cn(
                  "group flex h-7 items-center gap-0.5 rounded-full border pl-2.5 pr-1 text-caption transition-colors",
                  armed
                    ? "border-danger/50 bg-negative-soft text-negative-fg"
                    : "border-hairline bg-raised text-ink-2 hover:border-line-strong",
                )}
              >
                {armed ? (
                  <>
                    <span className="font-medium">Remove “{tag}”?</span>
                    <IconButton label="Confirm remove" onClick={() => confirmRemove(tag)} className={cn(CHIP_ICON, "text-danger")}>
                      <Check />
                    </IconButton>
                    <IconButton label="Cancel" onClick={cancelRemove} className={CHIP_ICON}>
                      <X />
                    </IconButton>
                  </>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() => dispatchDocSearch(unslug(tag))}
                      title={`Find “${unslug(tag)}” in this document`}
                      className="h-auto px-0 text-caption font-normal text-ink-1 hover:bg-transparent hover:underline"
                    >
                      {tag}
                    </Button>
                    <IconButton
                      label="Remove tag"
                      onClick={() => requestRemove(tag)}
                      className={cn(CHIP_ICON, "opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100")}
                    >
                      <X />
                    </IconButton>
                  </>
                )}
              </span>
            )
          })}
          {visible.length === 0 && filter && (
            <p className="text-caption text-ink-2">No tags match &ldquo;{filter}&rdquo;.</p>
          )}
        </div>
      )}
    </div>
  )
}
