// FlashcardManager -- the deck-management surface for a single
// standalone document on the Study page. Owns:
//   - paginated flashcard search (hooked up to fetchFlashcardSearch)
//   - selection mode + bulk delete + delete-all
//   - 4 generate-mutations (basic / technical / graph / cloze) routed
//     through GenerateButton
//   - the "Ready to Study" hero + per-document SessionHistory tail
//   - audit-#143 section filter banner consumed once on mount from
//     the studySectionFilter zustand value (set by ChapterGoals' Study
//     button in DocumentReader).
//
// Extracted from pages/Study.tsx. The Study
// page now treats this as a black-box per-document panel with three
// callbacks: documentId in, onStartStudy / onStartTeachback out.

import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, MessageSquare, Zap } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { EmptyState } from "@/components/ui/empty-state"
import { Eyebrow, SectionHeading } from "@/components/ui/heading"
import { Notice } from "@/components/ui/notice"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { SessionHistory } from "@/components/study/SessionHistory"
import { fetchSessions } from "@/lib/studyApi"
import { type StudyFilters } from "@/lib/studySessionService"
import { useAppStore } from "@/store"

import {
  GenerateError,
  bulkDeleteFlashcards,
  deleteAllFlashcardsForDocument,
  deleteFlashcard,
  fetchDocumentSections,
  fetchFlashcardSearch,
  fetchStudyStats,
  generateClozeFlashcards,
  generateFlashcards,
  generateFlashcardsFromGraph,
  generateTechnicalFlashcards,
  regenerateFlashcards,
  updateFlashcard,
} from "./api"
import { FlashcardCard } from "./FlashcardCard"
import { GenerateButton } from "./GenerateButton"
import { InsightsAccordion } from "./InsightsAccordion"
import type { DocumentSections, FlashcardSearchResponse } from "./types"
import { WeakAreasPanel } from "./WeakAreasPanel"

function HeroStat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-hairline bg-sunken px-4 py-2">
      <Eyebrow>{label}</Eyebrow>
      <span className="text-h3 font-semibold tabular-nums text-ink-1">{value}</span>
    </div>
  )
}

interface FlashcardManagerProps {
  documentId: string
  onStartStudy: (filters?: StudyFilters, resumeId?: string) => void
  onStartTeachback: (filters?: StudyFilters, resumeId?: string) => void
}

export function FlashcardManager({
  documentId,
  onStartStudy,
  onStartTeachback,
}: FlashcardManagerProps) {
  const [page, setPage] = useState(1)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [confirmBulkDelete, setConfirmBulkDelete] = useState<
    null | "selected" | "all" | "replace"
  >(null)
  // When the user clicks "Study" on a Chapter Goal in the reader,
  // DocumentReader sets `studySectionFilter` and navigates here. We consume
  // it once on mount, copy to local state, and clear the store value so
  // back-navigation away and back to /study doesn't silently re-apply it.
  const studySectionFilter = useAppStore((s) => s.studySectionFilter)
  const setStudySectionFilter = useAppStore((s) => s.setStudySectionFilter)
  const [activeSectionFilter, setActiveSectionFilter] = useState<{
    sectionId: string
    bloomLevelMin: number
  } | null>(null)
  useEffect(() => {
    if (studySectionFilter) {
      setActiveSectionFilter(studySectionFilter)
      setPage(1)
      setStudySectionFilter(null)
    }
    // run only when the store value transitions to non-null
  }, [studySectionFilter, setStudySectionFilter])
  const qc = useQueryClient()

  const { data: stats } = useQuery({
    queryKey: ["study-stats", documentId],
    queryFn: () => fetchStudyStats(documentId),
    enabled: !!documentId,
  })

  const { data: searchResult, isLoading: cardsLoading } = useQuery<FlashcardSearchResponse>({
    queryKey: [
      "flashcards-search",
      documentId,
      page,
      activeSectionFilter?.sectionId ?? "",
      activeSectionFilter?.bloomLevelMin ?? "",
    ],
    queryFn: () =>
      fetchFlashcardSearch({
        document_id: documentId,
        section_id: activeSectionFilter?.sectionId,
        bloom_level_min: activeSectionFilter?.bloomLevelMin,
        page,
        page_size: 20,
      }),
  })

  // What the replacement warning has to name. Every card on the document is
  // replaced, so every run built on one is left with nothing to practise --
  // the count below is exactly what the backend will remove.
  const { data: runs } = useQuery({
    queryKey: ["scoped-sessions", "document", documentId],
    queryFn: () => fetchSessions(1, 50, { documentId }),
    enabled: !!documentId,
    staleTime: 5_000,
  })
  const runCount = runs?.total ?? 0

  const { data: docData } = useQuery<DocumentSections>({
    queryKey: ["document-sections", documentId],
    queryFn: () => fetchDocumentSections(documentId),
    enabled: !!documentId,
  })

  // Heading for the active section filter banner; falls back to the id if
  // the document's sections haven't loaded yet.
  const activeSectionHeading =
    activeSectionFilter && docData
      ? docData.sections.find((s) => s.id === activeSectionFilter.sectionId)?.heading ??
        activeSectionFilter.sectionId
      : null

  const cards = searchResult?.items ?? []
  const totalCards = searchResult?.total ?? 0
  const totalPages = Math.ceil(totalCards / 20)

  // Reset selection when document changes (avoids deleting wrong doc's cards)
  useEffect(() => {
    setSelectedIds(new Set())
    setSelectionMode(false)
  }, [documentId])

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectAllOnPage() {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const c of cards) next.add(c.id)
      return next
    })
  }

  function clearSelection() {
    setSelectedIds(new Set())
  }

  // Mutations for update, delete, generate
  const updateMutation = useMutation({
    mutationFn: (args: { id: string; data: { question?: string; answer?: string } }) =>
      updateFlashcard(args.id, args.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["flashcards-search"] }),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteFlashcard,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["flashcards-search"] }),
  })

  // The runs go with the cards inside the delete call itself, the way a replace
  // does. Ending them from here afterwards raced it and left the history full
  // of rows that could not be entered.
  const afterCardsDeleted = (sessionsRemoved: number) => {
    qc.invalidateQueries({ queryKey: ["flashcards-search"] })
    qc.invalidateQueries({ queryKey: ["study-stats", documentId] })
    qc.invalidateQueries({ queryKey: ["scoped-sessions", "document", documentId] })
    qc.invalidateQueries({ queryKey: ["study-sessions-active"] })
    qc.invalidateQueries({ queryKey: ["study-sessions-completed"] })
    clearSelection()
    setSelectionMode(false)
    setConfirmBulkDelete(null)
    return sessionsRemoved > 0
      ? {
          description: `${sessionsRemoved} run${sessionsRemoved === 1 ? "" : "s"} removed; your progress record is kept.`,
        }
      : undefined
  }

  const bulkDeleteMutation = useMutation({
    mutationFn: bulkDeleteFlashcards,
    onSuccess: (res) => {
      const note = afterCardsDeleted(res.sessions_removed)
      toast.success(`Deleted ${res.deleted} flashcard${res.deleted === 1 ? "" : "s"}`, note)
    },
    onError: () => toast.error("Failed to delete selected flashcards"),
  })

  const deleteAllMutation = useMutation({
    mutationFn: () => deleteAllFlashcardsForDocument(documentId),
    onSuccess: (res) => {
      const note = afterCardsDeleted(res.sessions_removed)
      toast.success("All flashcards deleted for this document", note)
    },
    onError: () => toast.error("Failed to delete flashcards"),
  })

  // Regenerate (replace): one backend call, not delete-then-generate from here.
  // The old cards must still exist while the replacement is written -- they are
  // what the near-duplicate filter compares against, and they are what the user
  // keeps if the run produces nothing. Deleting first is what made "replace"
  // return the questions it had just removed, two cards short.
  const replaceMutation = useMutation({
    mutationFn: async () => {
      const count = Math.min(Math.max(totalCards || 10, 1), 50)
      // The runs go with the cards inside this one call. Ending them from here
      // afterwards raced it and left the history full of rows that could not be
      // entered; POST /flashcards/regenerate deletes the ones its replacement
      // emptied, and keeps their review events.
      return regenerateFlashcards({
        document_id: documentId,
        count,
        difficulty: "medium",
      })
    },
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      qc.invalidateQueries({ queryKey: ["study-stats", documentId] })
      qc.invalidateQueries({ queryKey: ["scoped-sessions", "document", documentId] })
      qc.invalidateQueries({ queryKey: ["study-sessions-active"] })
      qc.invalidateQueries({ queryKey: ["study-sessions-completed"] })
      clearSelection()
      setSelectionMode(false)
      setConfirmBulkDelete(null)
      setPage(1)
      if (result.kept_previous) {
        toast.error("No new cards could be written from this document — your deck is unchanged")
        return
      }
      const notes = [
        result.delivered < result.requested
          ? `Asked for ${result.requested}. The rest did not quote the source and were dropped.`
          : null,
        result.sessions_removed > 0
          ? `${result.sessions_removed} run${result.sessions_removed === 1 ? "" : "s"} removed; your progress record is kept.`
          : null,
      ].filter(Boolean)
      toast.success(
        `Replaced with ${result.delivered} fresh card${result.delivered === 1 ? "" : "s"}`,
        notes.length > 0 ? { description: notes.join(" ") } : undefined,
      )
    },
    onError: (err: Error) => {
      const msg =
        err instanceof GenerateError && err.status === 503
          ? err.message
          : "Failed to regenerate cards"
      toast.error(msg)
    },
  })

  const generateMutation = useMutation({
    mutationFn: generateFlashcards,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success("Cards generated successfully")
    },
    onError: (err: Error) => {
      const msg = err instanceof GenerateError && err.status === 503
        ? err.message
        : "Failed to generate cards"
      toast.error(msg)
    },
  })

  const generateTechnicalMutation = useMutation({
    mutationFn: generateTechnicalFlashcards,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success("Technical cards generated successfully")
    },
    onError: (err: Error) => {
      const msg = err instanceof GenerateError && err.status === 503
        ? err.message
        : "Failed to generate technical cards"
      toast.error(msg)
    },
  })

  const generateGraphMutation = useMutation({
    mutationFn: ({ documentId: did, k }: { documentId: string; k: number }) =>
      generateFlashcardsFromGraph(did, k),
    onSuccess: (cards) => {
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success(
        cards.length > 0
          ? `Generated ${cards.length} graph card${cards.length === 1 ? "" : "s"}`
          : "No graph relationships found for this document",
      )
    },
    onError: (err: Error) => {
      const msg = err instanceof GenerateError && err.status === 503
        ? err.message
        : "Failed to generate graph flashcards"
      toast.error(msg)
    },
  })

  const generateClozeMutation = useMutation({
    mutationFn: ({ sectionId, count }: { sectionId: string; count: number }) =>
      generateClozeFlashcards(sectionId, count),
    onSuccess: (cards) => {
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success(`Generated ${cards.length} cloze card${cards.length === 1 ? "" : "s"}`)
    },
    onError: (err: Error) => {
      const msg = err instanceof GenerateError && err.status === 503
        ? err.message
        : "Failed to generate cloze flashcards"
      toast.error(msg)
    },
  })

  // Hero card subtitle: branch on (due, new, zero, no cards)
  function heroSubtitle(): string {
    if (!stats) return ""
    const due = stats.due_today ?? 0
    const newCount = stats.new_today ?? 0
    if (due > 0 && newCount > 0) {
      return `${due} due for review and ${newCount} new card${newCount === 1 ? "" : "s"} to learn today.`
    }
    if (due > 0) {
      return `You have ${due} flashcard${due === 1 ? "" : "s"} due for review today.`
    }
    if (newCount > 0) {
      return `${newCount} new card${newCount === 1 ? "" : "s"} ready to learn.`
    }
    if (totalCards > 0) {
      return "You're all caught up. Practice early or generate more cards."
    }
    return "No flashcards yet. Generate some to begin."
  }

  const dueOrNew = (stats?.due_today ?? 0) > 0 || (stats?.new_today ?? 0) > 0
  const showHero = !!stats || totalCards > 0

  return (
    <div className="flex flex-col gap-8">
      {/* section filter banner -- visible when the user arrived here
          via "Study" on a Chapter Goal. Dismissing clears the filter and
          restores the unfiltered deck. */}
      {activeSectionFilter && (
        <Notice
          tone="info"
          action={
            <Button
              size="sm"
              onClick={() => {
                setActiveSectionFilter(null)
                setPage(1)
              }}
            >
              Clear filter
            </Button>
          }
        >
          Showing cards from <span className="font-semibold">{activeSectionHeading ?? "this section"}</span>
          {" — Bloom level ≥ "}
          {activeSectionFilter.bloomLevelMin}
        </Notice>
      )}
      {/* Ready to Study hero — always visible when we have stats or cards */}
      {showHero && (
        <Card className="flex flex-col gap-5 p-6 max-sm:p-4">
          <div>
            <h2 className="text-h2 font-semibold text-ink-1">
              {dueOrNew ? "Ready to Study" : totalCards > 0 ? "All Caught Up" : "No Cards Yet"}
            </h2>
            <p className="text-body text-ink-2">{heroSubtitle()}</p>
          </div>

          {stats && (
            <div className="flex gap-3">
              <HeroStat label="New" value={stats.new_today ?? 0} />
              <HeroStat label="Review" value={stats.due_today ?? 0} />
              <div className="flex flex-1 flex-col justify-center gap-2 rounded-lg border border-hairline bg-sunken px-4 py-2">
                <div className="flex justify-between">
                  <Eyebrow>Mastery</Eyebrow>
                  <span className="text-caption font-semibold tabular-nums text-ink-1">{stats.mastery_pct ?? 0}%</span>
                </div>
                <Progress value={stats.mastery_pct ?? 0} label="Mastery" className="h-1.5" />
              </div>
            </div>
          )}

          {totalCards > 0 && (
            <div className="flex gap-3 max-sm:flex-col">
              <Button variant="primary" size="md" onClick={() => onStartStudy()} disabled={!dueOrNew} className="flex-1">
                <Zap />
                {dueOrNew ? "Flashcard Review" : "Nothing Due"}
              </Button>
              <Button size="md" onClick={() => onStartTeachback()} className="flex-1">
                <MessageSquare />
                Teach-back Session
              </Button>
            </div>
          )}
        </Card>
      )}

      <div className="flex flex-wrap items-start justify-between gap-6">
        <SectionHeading title="Cards" count={totalCards} />

        <GenerateButton
          documentId={documentId}
          sections={docData?.sections || []}
          cards={cards}
          onGenerate={(req) => generateMutation.mutate({ ...req, document_id: documentId })}
          onGenerateFromGraph={(k) => generateGraphMutation.mutate({ documentId, k })}
          onGenerateCloze={(sectionId, count) =>
            generateClozeMutation.mutate({ sectionId, count })
          }
          onGenerateTechnical={(req) =>
            generateTechnicalMutation.mutate({ ...req, document_id: documentId })
          }
          isGenerating={
            generateMutation.isPending ||
            generateTechnicalMutation.isPending ||
            generateGraphMutation.isPending
          }
          isClozeGenerating={generateClozeMutation.isPending}
        />
      </div>

      {/* Bulk selection toolbar */}
      {totalCards > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-hairline bg-sunken px-3 py-2">
          {!selectionMode ? (
            <Button onClick={() => setSelectionMode(true)}>Select cards</Button>
          ) : (
            <>
              <span className="text-caption font-medium text-ink-2">{selectedIds.size} selected</span>
              <Button onClick={selectAllOnPage}>Select all on page</Button>
              <Button onClick={clearSelection}>Clear</Button>
              <Button
                variant="danger"
                onClick={() => setConfirmBulkDelete("selected")}
                disabled={selectedIds.size === 0 || bulkDeleteMutation.isPending}
              >
                Delete selected ({selectedIds.size})
              </Button>
              <Button
                onClick={() => {
                  setSelectionMode(false)
                  clearSelection()
                }}
              >
                Done
              </Button>
            </>
          )}
          <Button
            onClick={() => setConfirmBulkDelete("replace")}
            disabled={replaceMutation.isPending}
            className="ml-auto"
          >
            {replaceMutation.isPending ? <Loader2 className="animate-spin" /> : <Zap />}
            Regenerate (replace)
          </Button>
          <Button
            onClick={() => setConfirmBulkDelete("all")}
            disabled={deleteAllMutation.isPending}
            className="text-negative-fg"
          >
            Delete all ({totalCards})
          </Button>
        </div>
      )}

      {/* Bulk delete / replace confirmation */}
      {confirmBulkDelete && (() => {
        const isReplace = confirmBulkDelete === "replace"
        const busy =
          bulkDeleteMutation.isPending || deleteAllMutation.isPending || replaceMutation.isPending
        return (
          <Notice tone={isReplace ? "caution" : "negative"}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 flex-1 basis-64">
              {confirmBulkDelete === "selected"
                ? `Permanently delete ${selectedIds.size} selected flashcard${selectedIds.size === 1 ? "" : "s"}? Any practice run left with no card to practise goes too; your progress record is kept. This cannot be undone.`
                : isReplace
                  ? `Replace all ${totalCards} flashcard${totalCards === 1 ? "" : "s"} with a freshly generated set? The current cards go, and with them ${
                      runCount === 0
                        ? "any run built on them"
                        : `the ${runCount} practice run${runCount === 1 ? "" : "s"} below`
                    } -- your progress record (streak, reviews, accuracy) is kept. This cannot be undone.`
                  : `Permanently delete ALL ${totalCards} flashcards for this document, and with them ${
                      runCount === 0
                        ? "any run built on them"
                        : `the ${runCount} practice run${runCount === 1 ? "" : "s"} below`
                    }? Your progress record (streak, reviews, accuracy) is kept. This cannot be undone.`}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  onClick={() => {
                    if (confirmBulkDelete === "selected") {
                      bulkDeleteMutation.mutate(Array.from(selectedIds))
                    } else if (isReplace) {
                      replaceMutation.mutate()
                    } else {
                      deleteAllMutation.mutate()
                    }
                  }}
                  disabled={busy}
                >
                  {busy && <Loader2 className="animate-spin" />}
                  {isReplace ? "Replace" : "Confirm delete"}
                </Button>
                <Button onClick={() => setConfirmBulkDelete(null)}>Cancel</Button>
              </div>
            </div>
          </Notice>
        )
      })()}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 flex flex-col gap-4">
          {cardsLoading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2" aria-label="Loading cards">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-40" />
              ))}
            </div>
          ) : cards.length === 0 ? (
            <EmptyState icon={Zap} title="No cards found" hint="Generate some to get started." />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {cards.map(c => (
                <FlashcardCard
                  key={c.id}
                  card={c}
                  onUpdate={(id, data) => updateMutation.mutate({ id, data })}
                  onDelete={(id) => deleteMutation.mutate(id)}
                  isUpdating={updateMutation.isPending}
                  isDeleting={deleteMutation.isPending}
                  selectionMode={selectionMode}
                  selected={selectedIds.has(c.id)}
                  onToggleSelect={toggleSelect}
                />
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-center gap-2">
              <Button onClick={() => setPage(p => Math.max(1, p-1))} disabled={page <= 1}>Prev</Button>
              <span className="text-caption font-medium tabular-nums text-ink-2">{page} / {totalPages}</span>
              <Button onClick={() => setPage(p => Math.min(totalPages, p+1))} disabled={page >= totalPages}>Next</Button>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-6">
          <InsightsAccordion documentId={documentId} cards={cards} />
          <WeakAreasPanel documentId={documentId} onSelectSection={() => {}} />
        </div>
      </div>

      {/* Session history scoped to this document */}
      <SessionHistory
        scope={{ kind: "document", id: documentId }}
        onResume={(sid, mode) =>
          mode === "teachback"
            ? onStartTeachback(undefined, sid)
            : onStartStudy(undefined, sid)
        }
      />
    </div>
  )
}
