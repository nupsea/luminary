/**
 * Global Cmd+K / Ctrl+K search dialog (2D.3 + 2D.4).
 *
 * Renders against UnifiedSearchResult only -- the per-endpoint shape
 * (DocumentGroup, NoteSearchItem, FlashcardResponse) never reaches this
 * component. Adapters live in @/lib/unifiedSearch.
 */

import { FileText, Layers, Loader2, MessageCircle, Search, StickyNote, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useLocation } from "react-router-dom"

import { useDebounce } from "@/hooks/useDebounce"
import {
  fetchUnifiedSearch,
  loadRecentSeeks,
  pushRecentSeek,
  type SearchKind,
  type UnifiedSearchResult,
} from "@/lib/unifiedSearch"
import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { Button, IconButton } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { useAppStore } from "@/store"
import { apiFetch } from "@/lib/apiClient"

interface SearchDialogProps {
  open: boolean
  onClose: () => void
}

const KINDS: { id: SearchKind; label: string; icon: typeof FileText }[] = [
  { id: "document", label: "Documents", icon: FileText },
  { id: "note", label: "Notes", icon: StickyNote },
  { id: "flashcard", label: "Flashcards", icon: Layers },
]

const KIND_ICON: Record<SearchKind, typeof FileText> = {
  document: FileText,
  note: StickyNote,
  flashcard: Layers,
}

export function SearchDialog({ open, onClose }: SearchDialogProps) {
  const [dialogMode, setDialogMode] = useState<"search" | "ask">("search")
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<UnifiedSearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [activeKinds, setActiveKinds] = useState<Set<SearchKind>>(
    () => new Set<SearchKind>(["document", "note", "flashcard"]),
  )
  const [recent, setRecent] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const askInputRef = useRef<HTMLTextAreaElement>(null)
  const debouncedQuery = useDebounce(query, 300)
  const setActiveDocument = useAppStore((s) => s.setActiveDocument)
  const setNotesDocumentId = useAppStore((s) => s.setNotesDocumentId)
  const navigate = useNavigate()
  const location = useLocation()

  // Ask panel state
  const [askQuestion, setAskQuestion] = useState("")
  const [socraticMode, setSocraticMode] = useState(true)
  const [askAnswer, setAskAnswer] = useState("")
  const [askStreaming, setAskStreaming] = useState(false)
  const [askCitations, setAskCitations] = useState<{ section_heading: string; excerpt: string }[]>([])
  const activeDocumentId = useAppStore((s) => s.activeDocumentId)

  useEffect(() => {
    if (open) {
      setQuery("")
      setResults([])
      setAskAnswer("")
      setAskQuestion("")
      setAskCitations([])
      setAskStreaming(false)
      setRecent(loadRecentSeeks())
      setTimeout(() => {
        if (dialogMode === "ask") askInputRef.current?.focus()
        else inputRef.current?.focus()
      }, 50)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleAskSubmit = useCallback(async () => {
    if (!askQuestion.trim() || askStreaming) return
    setAskAnswer("")
    setAskCitations([])
    setAskStreaming(true)
    try {
      const res = await apiFetch("/qa", {
        method: "POST",
        body: {
          question: askQuestion,
          document_ids: activeDocumentId ? [activeDocumentId] : null,
          scope: activeDocumentId ? "single" : "all",
          socratic: socraticMode,
        },
      })
      if (!res.ok || !res.body) throw new Error("QA failed")
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ""
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split("\n")
        buf = lines.pop() ?? ""
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue
          try {
            const payload = JSON.parse(line.slice(6)) as Record<string, unknown>
            if (typeof payload.token === "string") {
              setAskAnswer((prev) => prev + payload.token)
            } else if (payload.done) {
              const cites = (payload.citations as { section_heading?: string; excerpt?: string }[] | undefined) ?? []
              setAskCitations(cites.map((c) => ({ section_heading: c.section_heading ?? "", excerpt: c.excerpt ?? "" })))
            }
          } catch { /* malformed line, skip */ }
        }
      }
    } finally {
      setAskStreaming(false)
    }
  }, [askQuestion, askStreaming, activeDocumentId, socraticMode])

  useEffect(() => {
    if (!debouncedQuery.trim()) {
      setResults([])
      return
    }
    let cancelled = false
    setLoading(true)
    fetchUnifiedSearch({
      q: debouncedQuery,
      kinds: Array.from(activeKinds),
    })
      .then((rows) => {
        if (!cancelled) setResults(rows)
      })
      .catch(() => {
        if (!cancelled) setResults([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [debouncedQuery, activeKinds])

  const handleResultClick = useCallback(
    (r: UnifiedSearchResult) => {
      pushRecentSeek(query)
      const fromState = { state: { from: location.pathname } }
      if (r.kind === "document") {
        if (r.documentId) setActiveDocument(r.documentId)
        navigate("/library", fromState)
      } else if (r.kind === "note") {
        if (r.documentId) setNotesDocumentId(r.documentId)
        navigate("/notes", fromState)
      } else {
        // Flashcard: route to Study. Use documentId so the study page can
        // restore deck context; falls through to landing when null.
        if (r.documentId) setActiveDocument(r.documentId)
        navigate("/study", fromState)
      }
      onClose()
    },
    [navigate, location.pathname, onClose, query, setActiveDocument, setNotesDocumentId],
  )

  const handleRecentClick = useCallback((q: string) => {
    setQuery(q)
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [])

  const toggleKind = useCallback((k: SearchKind) => {
    setActiveKinds((prev) => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      // Don't allow zero kinds -- empty facet set returns nothing, confusing UX.
      if (next.size === 0) next.add(k)
      return next
    })
  }, [])

  const counts = useMemo(() => {
    const c: Record<SearchKind, number> = { document: 0, note: 0, flashcard: 0 }
    for (const r of results) c[r.kind] += 1
    return c
  }, [results])

  // Radix owns the scrim, Escape, outside clicks and the focus trap.
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="top-24 flex max-w-xl translate-y-0 flex-col gap-0 overflow-hidden rounded-xl p-0">
        <DialogTitle className="sr-only">Search and ask</DialogTitle>
        <DialogDescription className="sr-only">Search your library, or ask a question about it</DialogDescription>
        <div className="border-b border-hairline px-4 py-3 pr-12">
          <SegmentedControl
            label="Mode"
            value={dialogMode}
            onChange={(m) => {
              setDialogMode(m)
              setTimeout(() => {
                if (m === "ask") askInputRef.current?.focus()
                else inputRef.current?.focus()
              }, 50)
            }}
            options={[
              { value: "search", label: <><Search aria-hidden /> Search</> },
              { value: "ask", label: <><MessageCircle aria-hidden /> Ask</> },
            ]}
          />
        </div>

        {dialogMode === "ask" ? (
          /* Ask panel */
          <div className="flex flex-col gap-0">
            <div className="flex items-start gap-2 border-b border-border px-4 py-3">
              <MessageCircle size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
              <textarea
                ref={askInputRef}
                value={askQuestion}
                onChange={(e) => setAskQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault()
                    void handleAskSubmit()
                  }
                }}
                placeholder="Ask a question about your documents…"
                rows={2}
                className="flex-1 resize-none bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {askStreaming ? (
                <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin text-muted-foreground" />
              ) : (
                <Button
                  variant="primary"
                  onClick={() => void handleAskSubmit()}
                  disabled={!askQuestion.trim()}
                  className="mt-0.5 h-7 px-2.5 text-caption"
                >
                  Ask
                </Button>
              )}
            </div>
            {/* Socratic toggle */}
            <div className="flex items-center gap-2 border-b border-border px-4 py-2">
              <Chip selected={socraticMode} onClick={() => setSocraticMode((v) => !v)} className="h-6 px-2 text-caption">
                Socratic {socraticMode ? "on" : "off"}
              </Chip>
              <span className="text-xs text-muted-foreground">
                {socraticMode ? "LLM asks first" : "Direct answer"}
              </span>
              {activeDocumentId && (
                <span className="ml-auto text-xs text-muted-foreground">
                  scope: current doc
                </span>
              )}
            </div>
            {/* Streaming answer */}
            {(askAnswer || askStreaming) && (
              <div className="max-h-[50vh] overflow-y-auto px-4 py-3">
                <MarkdownRenderer>{askAnswer}</MarkdownRenderer>
                {askCitations.length > 0 && (
                  <div className="mt-3 flex flex-col gap-1">
                    {askCitations.slice(0, 3).map((c, i) => (
                      <div key={i} className="rounded bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
                        <span className="font-medium">{c.section_heading}</span>
                        {c.excerpt && <span className="ml-1 opacity-70">— {c.excerpt.slice(0, 80)}…</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
        {/* Search input row */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search size={16} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search documents, notes, flashcards…"
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          {query && (
            <IconButton label="Clear search" tooltip={false} onClick={() => setQuery("")} className="size-6 [&_svg]:size-3.5">
              <X />
            </IconButton>
          )}
        </div>

        {/* Facet chips */}
        <div className="flex items-center gap-1.5 border-b border-border px-4 py-2">
          {KINDS.map(({ id, label, icon: Icon }) => {
            const active = activeKinds.has(id)
            return (
              <Chip
                key={id}
                selected={active}
                onClick={() => toggleKind(id)}
                count={query && active && counts[id] > 0 ? counts[id] : undefined}
                className="h-6 gap-1 px-2 text-caption [&_svg]:size-3"
              >
                <Icon aria-hidden />
                {label}
              </Chip>
            )
          })}
        </div>

        {/* Results / recents */}
        <div className="max-h-[60vh] overflow-y-auto">
          {!query && recent.length > 0 && (
            <div className="px-4 py-3">
              <p className="lum-eyebrow mb-1.5">Recent</p>
              <div className="flex flex-col">
                {recent.map((r) => (
                  <Button
                    key={r}
                    variant="ghost"
                    onClick={() => handleRecentClick(r)}
                    className="h-auto justify-start px-2 py-1.5 text-body font-normal text-ink-1 [&_svg]:size-3"
                  >
                    <Search aria-hidden className="text-ink-2" />
                    <span className="truncate">{r}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}

          {!query && recent.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              Start typing to search across documents, notes, and flashcards.
            </p>
          )}

          {loading && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">Searching…</p>
          )}
          {!loading && query && results.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              No results for &quot;{query}&quot;
            </p>
          )}
          {!loading && results.length > 0 && (
            <>
              <p className="px-4 pt-3 text-xs text-muted-foreground">
                {results.length} result{results.length !== 1 ? "s" : ""}
              </p>
              <ul className="flex flex-col">
                {results.map((r) => {
                  const Icon = KIND_ICON[r.kind]
                  return (
                    <li key={r.key}>
                      <Button
                        variant="ghost"
                        onClick={() => handleResultClick(r)}
                        className="h-auto w-full flex-col items-stretch gap-0.5 whitespace-normal rounded-none border-b border-hairline px-4 py-2 text-left font-normal"
                      >
                        <div className="flex items-center gap-2 text-sm text-foreground">
                          <Icon size={13} className="shrink-0 text-primary" />
                          <span className="truncate font-medium">{r.title}</span>
                          <span className="ml-auto shrink-0 text-eyebrow uppercase text-ink-2">
                            {r.kind}
                          </span>
                        </div>
                        {(r.snippet || r.context) && (
                          <div className="flex items-center gap-2 pl-5 text-xs text-muted-foreground">
                            {r.context && <span className="shrink-0">{r.context}</span>}
                            {r.snippet && (
                              <span className="line-clamp-1 text-foreground/70">{r.snippet}</span>
                            )}
                          </div>
                        )}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
