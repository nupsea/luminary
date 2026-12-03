/**
 * Study tab: the landing (today, ways to practise, shelves), a collection's dashboard, or one
 * book's chapter map and cards. A running session replaces the tab's content.
 */

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, useEffect, useRef } from "react"
import { ArrowLeft, Loader2 } from "lucide-react"
import { useBackNavigation } from "@/hooks/useBackNavigation"
import { toast } from "sonner"
import { ModelSelector } from "@/components/ModelSelector"
import { buildModelOptions, cloudOverrideAllowed, effectiveDefaultModel, shouldClearPrivateModeOverride } from "@/lib/chatSettingsUtils"
import { fetchLLMSettings } from "@/lib/llmSettings"
import { useAppStore } from "@/store"
import { useEffectiveActiveDocument } from "@/hooks/useEffectiveActiveDocument"
import { isDocumentReady } from "@/lib/documentReadiness"
import {
  FLASHCARD_CARD_LIMIT,
  StudySession,
} from "@/components/StudySession"
import {
  TEACHBACK_CARD_LIMIT,
  TeachbackSession,
} from "@/components/TeachbackSession"
import { CollectionStudyDashboard } from "@/components/study/CollectionStudyDashboard"
import type { Flashcard } from "@/lib/studyApi"
import {
  type PrepareStudySessionOptions,
  type PreparedStudySessionOutcome,
  type StudyFilters,
  type StudyMode,
  prepareSectionStudyFromCards,
  prepareStudySession,
} from "@/lib/studySessionService"


import { useTimeOnTask } from "@/lib/useTimeOnTask"
import { studyScopeDocumentId } from "./studyScope"
import { apiGet, apiPost } from "@/lib/apiClient"

import type { DocListItem } from "./Study/types"
import { fetchDocList } from "./Study/api"
import { StudyBrowser, type CollectionNode } from "./Study/StudyBrowser"
import { BookView } from "./Study/BookView"
import { StudyLanding } from "./Study/StudyLanding"
import type { StudyTopic } from "@/components/DocumentTopics"
import { type Chapter, practiceChapter } from "@/lib/chapterApi"
import { topCards } from "@/lib/topCards"

export type { DocListItem } from "./Study/types"  // re-exported for Progress.tsx

export default function Study() {
  const queryClient = useQueryClient()
  const { canGoBack, backLabel, goBack } = useBackNavigation()
  const {
    setActiveDocument,
    activeCollectionId,
    setActiveCollectionId,
    pendingStudyResume,
    setPendingStudyResume,
    pendingStudyStart,
    setPendingStudyStart,
  } = useAppStore()

  // Effective doc: ready-only fallback so we never feed an in-progress doc
  // into prepareStudySession or FlashcardManager. Both depend on populated
  // chunks/embeddings/flashcards, which simply don't exist mid-ingestion.
  const { doc: effectiveDoc, effectiveDocumentId, isFallingBack, rawActiveId } =
    useEffectiveActiveDocument()
  // When a collection is active, suppress the lastReadyDocumentId fallback so
  // the DocPicker shows no selection and startStudy doesn't mix a stale document
  // scope into a collection-scoped session.
  //
  // `rawActiveId` rather than `effectiveDocumentId` decides whether a document
  // is open at all. The hook falls back to the last-read document so a surface
  // always has something to render, which on Study meant the landing page --
  // the due-review CTA, the session manager and the collection grid -- could
  // not be reached: clicking the "Study" heading clears the selection, the
  // fallback immediately supplied the most recent document, and the page
  // reopened it. `effectiveDocumentId` still supplies the id, so a selection
  // that is mid-ingestion keeps falling back to a readable one with its banner.
  const studyDocumentId = studyScopeDocumentId(
    activeCollectionId,
    rawActiveId,
    effectiveDocumentId,
  )

  // Study-session lifecycle lives entirely in this one state variable.
  // It is ONLY mutated by explicit user handlers (handleStartFlashcard,
  // handleStartTeachback, handleExit). Session creation happens in the
  // "preparing" phase via prepareStudySession (one user click = one call).
  type StudyPhase =
    | { phase: "idle" }
    | { phase: "preparing"; mode: StudyMode; progress?: string }
    | {
        phase: "ready"
        mode: StudyMode
        outcome: PreparedStudySessionOutcome
        scopeForBeginNew: PrepareStudySessionOptions
      }
  // Per-surface model override; "" follows Settings, exactly as Ask does.
  const [studyModel, setStudyModel] = useState("")
  const [studyPhase, setStudyPhase] = useState<StudyPhase>({ phase: "idle" })

  // The hub draws review and study as separate slices, so a running flashcard
  // session is attributed to review and everything else on this page to study.
  // Both are sampled the same way as reading, rather than derived from
  // study_sessions wall clock: one pie needs one basis, or the slices are not
  // parts of the same whole.
  useTimeOnTask(
    studyPhase.phase === "ready" && studyPhase.mode === "flashcard" ? "review" : "study",
    null,
  )

  const { data: collections = [] } = useQuery({
    queryKey: ["collections-list"],
    queryFn: async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return await apiGet<any[]>("/collections/tree")
      } catch {
        return []
      }
    },
  })

  const { data: llmSettings } = useQuery({
    queryKey: ["llm-settings"],
    queryFn: fetchLLMSettings,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  })
  const studyProvider = llmSettings?.provider
  // Private mode's promise is on-device only, so a cloud model must never be
  // offered as a per-generation override there -- see the matching guard in
  // Chat.tsx.
  const studyCloudAllowed = cloudOverrideAllowed(llmSettings?.mode)
  const { data: studyCloudModels } = useQuery({
    queryKey: ["study-cloud-models", studyProvider],
    queryFn: () =>
      apiGet<{ id: string }[]>("/settings/llm/models", { provider: studyProvider as string }),
    enabled: Boolean(studyProvider) && studyCloudAllowed,
    staleTime: 300_000,
  })
  const studyCloudModelChoices = studyCloudAllowed
    ? (studyCloudModels ?? []).map((m) => `${studyProvider}/${m.id}`)
    : []

  // Derived, not cleared -- see the matching note in Chat.tsx. Every send
  // reads `activeStudyModel`, never `studyModel`.
  const activeStudyModel = shouldClearPrivateModeOverride(llmSettings?.mode, studyModel)
    ? ""
    : studyModel

  const { data: docList = [] } = useQuery<DocListItem[]>({
    queryKey: ["study-doc-list"],
    queryFn: fetchDocList,
  })

  const startStudy = async (
    mode: StudyMode,
    filters: StudyFilters | null,
    resumeId: string | null,
  ) => {
    // Guard: if we are already preparing or in a ready state, ignore the
    // click. This prevents a double-click (or a re-fired event from a
    // downstream component) from launching two prepareStudySession calls.
    if (studyPhase.phase !== "idle") return

    setStudyPhase({ phase: "preparing", mode })
    const options: PrepareStudySessionOptions = {
      mode,
      documentId: studyDocumentId,
      collectionId: activeCollectionId ?? null,
      filters: filters ?? undefined,
      cardLimit:
        mode === "teachback" ? TEACHBACK_CARD_LIMIT : FLASHCARD_CARD_LIMIT,
      resumeSessionId: resumeId,
    }
    try {
      const outcome = await prepareStudySession(options)
      setStudyPhase({
        phase: "ready",
        mode,
        outcome,
        scopeForBeginNew: { ...options, resumeSessionId: null },
      })
    } catch (err) {
      console.warn("Failed to prepare study session", err)
      setStudyPhase({ phase: "idle" })
      toast.error("Could not start study session. Please try again.")
    }
  }

  const handleStartFlashcard = (filters?: StudyFilters, resumeId?: string) => {
    void startStudy("flashcard", filters ?? null, resumeId ?? null)
  }

  const handleStartTeachback = (
    filters?: StudyFilters,
    resumeId?: string,
  ) => {
    void startStudy("teachback", filters ?? null, resumeId ?? null)
  }

  // One section's cards: its deck when it holds `atLeast`, else that plus `write` new ones
  // written from the section alone. By id, never heading: a heading can be shared or tidied.
  const cardsForSection = async (
    documentId: string,
    sectionId: string,
    atLeast: number,
    write: number,
  ): Promise<Flashcard[]> => {
    const existing = await apiGet<{ items: Flashcard[] }>("/flashcards/search", {
      document_id: documentId,
      section_id: sectionId,
      page_size: FLASHCARD_CARD_LIMIT,
    })
    const cards = existing.items ?? []
    if (cards.length >= atLeast) return cards
    const written = await apiPost<Flashcard[]>("/flashcards/generate", {
      document_id: documentId,
      scope: "section",
      section_id: sectionId,
      count: write,
      ...(activeStudyModel ? { model: activeStudyModel } : {}),
    })
    return [...cards, ...written]
  }

  // Study one coherent SECTION in either mode: use its existing cards (or generate them from its own
  // text), then run a flashcard review or teach-back scoped to that section. Reuses the existing
  // generator + StudySession/TeachbackSession + FSRS.
  const runSectionStudy = async (sectionId: string, mode: StudyMode) => {
    if (studyPhase.phase !== "idle" || !studyDocumentId) return
    setStudyPhase({ phase: "preparing", mode })
    try {
      const cards = await cardsForSection(studyDocumentId, sectionId, 1, 8)
      if (cards.length === 0) {
        setStudyPhase({ phase: "idle" })
        toast.error("Couldn't generate cards for this section — is the model (Ollama) running?")
        return
      }
      const outcome = await prepareSectionStudyFromCards(studyDocumentId, cards, mode)
      const scope: PrepareStudySessionOptions = {
        mode,
        documentId: studyDocumentId,
        collectionId: null,
        filters: { section_id: sectionId },
        cardLimit: FLASHCARD_CARD_LIMIT,
        resumeSessionId: null,
      }
      setStudyPhase({ phase: "ready", mode, outcome, scopeForBeginNew: scope })
    } catch (err) {
      console.warn("Failed to study section", err)
      setStudyPhase({ phase: "idle" })
      toast.error("Couldn't start studying this section.")
    }
  }

  // Every chapter in turn: its top few cards, writing them where it has too few.
  const sweepStopped = useRef(false)
  const runAllChaptersStudy = async (topics: StudyTopic[], perChapter: number) => {
    if (studyPhase.phase !== "idle" || !studyDocumentId) return
    const documentId = studyDocumentId
    sweepStopped.current = false
    const picked = new Map<string, Flashcard>()
    let empty = 0
    for (const [i, topic] of topics.entries()) {
      if (sweepStopped.current) break
      setStudyPhase({
        phase: "preparing",
        mode: "flashcard",
        progress: `${topic.title} (${i + 1} of ${topics.length})`,
      })
      let top: Flashcard[] = []
      try {
        const cards = await cardsForSection(documentId, topic.sectionId, perChapter, perChapter)
        top = topCards(cards, perChapter)
      } catch (err) {
        console.warn("No cards for chapter", topic.title, err)
      }
      if (top.length === 0) empty += 1
      for (const card of top) picked.set(card.id, card)
    }
    if (picked.size === 0) {
      setStudyPhase({ phase: "idle" })
      toast.error(
        sweepStopped.current
          ? "Stopped before any questions were ready."
          : "Couldn't write questions for any chapter — is the model (Ollama) running?",
      )
      return
    }
    if (empty > 0) {
      toast.warning(`${empty} chapter${empty === 1 ? " has" : "s have"} no questions yet and ${empty === 1 ? "is" : "are"} left out.`)
    }
    try {
      const outcome = await prepareSectionStudyFromCards(documentId, [...picked.values()], "flashcard")
      const scope: PrepareStudySessionOptions = {
        mode: "flashcard",
        documentId,
        collectionId: null,
        cardLimit: FLASHCARD_CARD_LIMIT,
        resumeSessionId: null,
      }
      setStudyPhase({ phase: "ready", mode: "flashcard", outcome, scopeForBeginNew: scope })
    } catch (err) {
      console.warn("Failed to study all chapters", err)
      setStudyPhase({ phase: "idle" })
      toast.error("Couldn't start studying these chapters.")
    }
  }

  // A chapter run (#231): the cards the draw admitted to review, all of them.
  const runChapterStudy = async (chapter: Chapter, mode: StudyMode, count: number) => {
    if (studyPhase.phase !== "idle" || !studyDocumentId) return
    setStudyPhase({ phase: "preparing", mode })
    try {
      const cards = await practiceChapter(studyDocumentId, chapter.id, count)
      void queryClient.invalidateQueries({ queryKey: ["chapters", studyDocumentId] })
      const outcome = await prepareSectionStudyFromCards(studyDocumentId, cards, mode)
      const scope: PrepareStudySessionOptions = {
        mode,
        documentId: studyDocumentId,
        collectionId: null,
        cardLimit: FLASHCARD_CARD_LIMIT,
        resumeSessionId: null,
      }
      setStudyPhase({ phase: "ready", mode, outcome, scopeForBeginNew: scope })
    } catch (err) {
      console.warn("Failed to study chapter", err)
      setStudyPhase({ phase: "idle" })
      toast.error("Couldn't start this chapter.")
    }
  }

  const handleStudySection = (sectionId: string) => void runSectionStudy(sectionId, "flashcard")
  const handleTeachbackSection = (sectionId: string) => void runSectionStudy(sectionId, "teachback")

  // Auto-resume a session interrupted by "Open in reader" navigation.
  // SourceContextPanel saves session info to the store before navigating away;
  // when the user clicks "Back to Study" we land here in idle state and resume.
  useEffect(() => {
    if (pendingStudyResume && studyPhase.phase === "idle") {
      const { sessionId, mode } = pendingStudyResume
      setPendingStudyResume(null)
      void startStudy(mode, null, sessionId)
    }
  // startStudy is re-created each render; only trigger when pendingStudyResume changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingStudyResume])

  // Auto-start a fresh session when arriving from a direct "Study this document"
  // action (the reader header). We prepare against the EXPLICIT documentId rather
  // than the effective-active-doc fallback, so the scope is deterministic. If the
  // document has no cards yet, we land on its Study dashboard (where "Generate"
  // lives) instead of a dead-end empty-session screen.
  useEffect(() => {
    if (!pendingStudyStart || studyPhase.phase !== "idle") return
    const { mode, documentId } = pendingStudyStart
    setPendingStudyStart(null)
    if (documentId) {
      setActiveCollectionId(null)
      setActiveDocument(documentId)
    }
    void (async () => {
      setStudyPhase({ phase: "preparing", mode })
      const options: PrepareStudySessionOptions = {
        mode,
        documentId,
        collectionId: null,
        cardLimit: mode === "teachback" ? TEACHBACK_CARD_LIMIT : FLASHCARD_CARD_LIMIT,
        resumeSessionId: null,
      }
      try {
        const outcome = await prepareStudySession(options)
        if (outcome.kind === "empty") {
          setStudyPhase({ phase: "idle" })
          toast("No cards yet for this document — generate some below to start.")
          return
        }
        setStudyPhase({
          phase: "ready",
          mode,
          outcome,
          scopeForBeginNew: { ...options, resumeSessionId: null },
        })
      } catch (err) {
        console.warn("Failed to auto-start study", err)
        setStudyPhase({ phase: "idle" })
        toast.error("Could not start study session. Please try again.")
      }
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingStudyStart])

  // Walk the nested collection tree to find a name by id.
  const findCollectionName = (
    items: CollectionNode[],
    id: string | null,
  ): string | null => {
    if (!id) return null
    for (const item of items) {
      if (item.id === id) return item.name ?? null
      if (item.children?.length) {
        const found = findCollectionName(item.children, id)
        if (found) return found
      }
    }
    return null
  }

  const activeDocTitle = effectiveDoc?.title ?? null
  const activeCollectionName = findCollectionName(collections as CollectionNode[], activeCollectionId)
  const subjectLabel =
    activeCollectionName || activeDocTitle || null

  const handleExit = () => {
    setStudyPhase({ phase: "idle" })
    for (const key of ["study-due-count", "study-shelves", "study-week-history"]) {
      void queryClient.invalidateQueries({ queryKey: [key] })
    }
  }

  // ---- Active session routes ------------------------------------------------
  if (studyPhase.phase === "preparing") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3">
        <Loader2
          size={32}
          className={
            studyPhase.mode === "teachback"
              ? "animate-spin text-violet-500"
              : "animate-spin text-primary"
          }
        />
        {studyPhase.progress && (
          <>
            <p className="text-sm text-muted-foreground">Preparing questions: {studyPhase.progress}</p>
            <button
              onClick={() => {
                sweepStopped.current = true
              }}
              className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
            >
              Stop and study what's ready
            </button>
          </>
        )}
      </div>
    )
  }

  if (studyPhase.phase === "ready" && studyPhase.mode === "flashcard") {
    return (
      <StudySession
        initial={
          studyPhase.outcome.kind === "empty"
            ? { kind: "empty" }
            : {
                kind: studyPhase.outcome.kind,
                session: studyPhase.outcome.session,
              }
        }
        scopeForBeginNew={studyPhase.scopeForBeginNew}
        onExit={handleExit}
      />
    )
  }

  if (studyPhase.phase === "ready" && studyPhase.mode === "teachback") {
    return (
      <TeachbackSession
        initial={
          studyPhase.outcome.kind === "empty"
            ? { kind: "empty" }
            : {
                kind: studyPhase.outcome.kind,
                session: studyPhase.outcome.session,
              }
        }
        scopeForBeginNew={studyPhase.scopeForBeginNew}
        onExit={handleExit}
        subjectLabel={subjectLabel}
      />
    )
  }

  // ---- Main study dashboard -------------------------------------------------
  return (
    <div className="flex h-full flex-col bg-background">
      {/* Header. relative z-30 lifts this bar (and the StudyBrowser dropdown it
          contains) above the scrolling content below, so the popover isn't
          composited under the hero card. */}
      <div className="relative z-30 flex items-center justify-between border-b border-border bg-card/30 px-8 py-3 backdrop-blur-md">
        <div className="flex items-center gap-8">
          {canGoBack && (
            <button
              onClick={goBack}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ArrowLeft size={12} />
              {backLabel}
            </button>
          )}
          <h1
            className="cursor-pointer text-xl font-bold tracking-tight text-foreground"
            onClick={() => {
              setActiveCollectionId(null)
              setActiveDocument(null)
            }}
          >
            Study
          </h1>

          <StudyBrowser
            docs={docList.filter(isDocumentReady)}
            collections={collections as CollectionNode[]}
            activeDocId={studyDocumentId}
            activeCollectionId={activeCollectionId}
            onSelectDoc={(id) => {
              setActiveCollectionId(null)
              setActiveDocument(id)
            }}
            onSelectCollection={(id) => {
              setActiveDocument(null)
              setActiveCollectionId(id)
            }}
            onClear={() => {
              setActiveCollectionId(null)
              setActiveDocument(null)
            }}
          />
        </div>

        <ModelSelector
          value={activeStudyModel}
          onChange={setStudyModel}
          localModels={
            buildModelOptions(llmSettings).length > 0
              ? buildModelOptions(llmSettings)
              : (llmSettings?.available_local_models ?? [])
          }
          cloudModels={studyCloudModelChoices}
          effectiveDefault={effectiveDefaultModel(llmSettings)}
          surface="study"
        />
      </div>

      <div className="flex-1 overflow-auto p-8 lg:p-12">
        {activeCollectionId ? (
          <CollectionStudyDashboard
            collectionId={activeCollectionId}
            onBack={() => setActiveCollectionId(null)}
            onStartStudy={handleStartFlashcard}
            onStartTeachback={(filters, resumeId) =>
              handleStartTeachback(filters, resumeId)
            }
            onNavigateToCollection={(id) => setActiveCollectionId(id)}
          />
        ) : studyDocumentId ? (
          <>
            {isFallingBack && (() => {
              const ingestingTitle = docList.find(d => d.id === rawActiveId)?.title ?? "A recently selected document"
              const fallbackTitle = effectiveDoc?.title ?? "this document"
              return (
                <div className="mb-4 flex items-center justify-between gap-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                  <span>
                    <span className="font-medium">{ingestingTitle}</span> is still processing.
                    {" "}Showing <span className="font-medium">{fallbackTitle}</span> in the meantime.
                  </span>
                  <button
                    onClick={() => setActiveDocument(null)}
                    className="shrink-0 text-xs underline underline-offset-2 hover:text-amber-900"
                  >
                    Clear selection
                  </button>
                </div>
              )
            })()}
            <BookView
              documentId={studyDocumentId}
              title={docList.find((d) => d.id === studyDocumentId)?.title ?? activeDocTitle}
              onRecall={handleStartFlashcard}
              onExplain={handleStartTeachback}
              onPracticeChapter={(chapter, mode, count) => void runChapterStudy(chapter, mode, count)}
              onStudySection={handleStudySection}
              onTeachbackSection={handleTeachbackSection}
              onStudyAll={(topics, perChapter) => void runAllChaptersStudy(topics, perChapter)}
            />
          </>
        ) : (
          <StudyLanding
            onRecall={() => handleStartFlashcard()}
            onExplain={() => handleStartTeachback()}
            onOpenShelf={(shelf) => {
              if (shelf.kind === "collection") {
                setActiveDocument(null)
                setActiveCollectionId(shelf.id)
              } else {
                setActiveCollectionId(null)
                setActiveDocument(shelf.id)
              }
            }}
            onResume={(sessionId, documentId, collectionId, mode) => {
              if (documentId) setActiveDocument(documentId)
              if (collectionId) setActiveCollectionId(collectionId)
              void startStudy(mode === "flashcard" ? "flashcard" : "teachback", null, sessionId)
            }}
          />
        )}
      </div>
    </div>
  )
}
