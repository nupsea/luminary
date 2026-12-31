import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Brain, ChevronLeft, ChevronRight, GitCompareArrows, Highlighter, Lightbulb, MessageSquare, PanelRightClose, PanelRightOpen, RefreshCw, ScrollText, Search, Star, StickyNote, Trash2, X, type LucideIcon } from "lucide-react"
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useBackNavigation } from "@/hooks/useBackNavigation"
import { toast } from "sonner"

import type { ExplainMode } from "@/components/reader/SelectionActionBar"
import { IngestionHealthPanel } from "@/components/library/IngestionHealthPanel"
import { KIND_ICONS, KIND_LABELS, formatWordCount, isYouTubeDoc, relativeDate } from "@/components/library/utils"
import { ApiError, apiDelete, apiGet, apiUrl } from "@/lib/apiClient"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { deleteNote } from "@/lib/notesApi"
import { logger } from "@/lib/logger"
import { toggleDocumentFavorite } from "@/pages/Learning/api"
import { useTimeOnTask } from "@/lib/useTimeOnTask"
import type { Chapter, ReaderPlace as ChapterPlace } from "@/lib/chapterApi"
import { cn, stripMarkdown } from "@/lib/utils"
import { useAppStore } from "@/store"
import { Button, IconButton } from "@/components/ui/button"

const HEADER_ACTION = "h-8 gap-1.5 px-2 text-ui text-ink-2 [&_svg]:size-3.5"
const HEADER_BUTTON = "h-8 gap-1.5 px-2.5 text-caption [&_svg]:size-3.5"
const TAB = "h-9 flex-1 rounded-none border-b-2 text-caption font-medium hover:bg-transparent"
const BAR_ICON = "h-9 w-8 rounded-none [&_svg]:size-3.5"
const TINY_ACTION = "h-6 px-1.5 text-eyebrow tracking-normal"
const TINY_LINK = "h-6 px-1.5 text-caption"
const ROW_BUTTON = "h-auto min-w-0 flex-1 justify-start whitespace-normal px-3 text-left font-normal"

import { ChapterGoalsPanel } from "./ChapterGoalsPanel"
import { ChapterEndPrompt } from "./ChapterEndPrompt"
import { ChapterPretest } from "./ChapterPretest"
import { useChapterPretest } from "./useChapterPretest"
import { ChapterPracticePanel } from "./ChapterPracticePanel"
import { useChapterEndOffer } from "./useChapterEndOffer"
import { PracticePanel } from "./PracticePanel"
import { isSurfaceVisible } from "@/lib/surfaceManifest"
import { PanelZoomResetButton } from "@/components/PanelZoomResetButton"

// Full-mode only, folded at BUILD time. FEYNMAN_VISIBLE below gates rendering,
// which hid the button but still compiled the panel and its /feynman/* calls
// into the public Learning chunk. LUMINARY_MODE is a vite `define`, so a public
// build folds this to null and drops the dynamic import.
// Compared against `import.meta.env.VITE_LUMINARY_MODE`, NOT the exported
// LUMINARY_MODE constant. vite `define` substitutes the env expression
// textually before parsing, so this folds to `"public" === "full"` -> false and
// Rollup drops the branch with its dynamic import. LUMINARY_MODE is the return
// value of resolveMode(), which Rollup cannot constant-fold -- using it here
// emits a separate chunk that still ships. Measured both ways.
const loadLastPracticed =
  import.meta.env.VITE_LUMINARY_MODE === "full"
    ? (documentId: string) =>
        import("./feynmanSessions").then((m) => m.lastPracticedBySection(documentId))
    : null

const FeynmanPanel =
  import.meta.env.VITE_LUMINARY_MODE === "full"
    ? lazy(() => import("./FeynmanPanel").then((m) => ({ default: m.FeynmanPanel })))
    : null

import { EPUBViewer, type EPUBViewerHandle } from "./EPUBViewer"
import { epubPlaceOf } from "./epubPlace"
import { ExplanationPanel } from "./ExplanationPanel"
import { prefetchFeynmanSummary } from "./feynmanSummaryCache"
import { COLOR_CLASSES } from "./highlightColors"
import { readerLandingTab } from "./hooks/readerLandingTab"
import { useReaderHistory, type ReaderPlace } from "./hooks/useReaderHistory"
import { useReaderKeyboardShortcuts } from "./hooks/useReaderKeyboardShortcuts"
import { useReaderTabs } from "./hooks/useReaderTabs"
import { useReadingPlace } from "./hooks/useReadingPlace"
import { createPracticeReturn } from "./hooks/practiceReturn"
import { useReadingProgress } from "./hooks/useReadingProgress"
import { useSectionListCollapse } from "./hooks/useSectionListCollapse"
import { useSelectionWorkflow } from "./hooks/useSelectionWorkflow"
import { InDocSearchBar, type DocumentSectionSearchResult } from "./InDocSearchBar"
import { orderHitsByDocument } from "./searchHighlight"
import { AudioMiniPlayer, VideoPlayer } from "./MediaPlayers"
import { NoteComposer } from "@/components/notes/NoteComposer"
import { PDFViewer, type PDFViewerHandle } from "./PDFViewer"
import { ReadView } from "./ReadView"
import { resolveChunkFromDom, resolveFromDom, resolvePdfFallback, resolvePdfPageFromDom } from "./resolveSourceRefUtils"
import { ResumeBanner } from "./ResumeBanner"
import { SectionListItem, type SectionHeatmapItem } from "./SectionListItem"
import { SelectionActionBar } from "./SelectionActionBar"
import { useResizablePanel } from "@/hooks/useResizablePanel"
import { PanelResizer } from "./PanelResizer"
import { SummaryPanel } from "./SummaryPanel"
import { ChatConversation } from "@/pages/Chat/ChatConversation"
import { docThreadKey } from "@/store/chatThreads"
import type { SourceCitation } from "@/components/SourceCitationChips"
import { buildCitationTarget, resolveInPlaceCitation, type InPlaceCitation } from "@/lib/citation"
import type { AnnotationItem, DocumentDetail, SectionItem } from "./types"
import { YouTubeTranscriptView } from "./YouTubeTranscriptView"

// The Feynman session talks to the `feynman` router, which only full mode mounts.
// Gated on content type alone, the button shipped in public builds and answered 404.
const FEYNMAN_VISIBLE = isSurfaceVisible("feynman")

// Shows the component stack on screen: the desktop webview keeps no console, so a
// screenshot of this panel is the only crash report a user can send.
class DocumentReaderErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null; componentStack: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { error: null, componentStack: "" }
  }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    logger.error("[Reader] render error", { error: String(error), componentStack: errorInfo.componentStack ?? "" })
    this.setState({ componentStack: errorInfo.componentStack ?? "" })
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center p-8 text-center">
          <div className="mb-4 rounded-full bg-negative-soft p-4 text-negative-fg">
            <X aria-hidden className="size-8" />
          </div>
          <h2 className="mb-2 text-h2 font-semibold text-ink-1">Something went wrong</h2>
          <p className="mb-4 max-w-md text-body text-ink-2">
            The document reader encountered a runtime error. Details: {this.state.error.message}
          </p>
          {this.state.componentStack && (
            <pre className="mb-4 max-h-48 max-w-xl overflow-auto rounded-md border border-hairline bg-sunken p-2 text-left font-mono text-eyebrow tracking-normal text-ink-2">
              {this.state.componentStack.trim().split("\n").slice(0, 12).join("\n")}
            </pre>
          )}
          <div className="flex gap-2">
            <Button variant="primary" size="md" onClick={() => this.setState({ error: null, componentStack: "" })}>
              Try again
            </Button>
            <Button variant="ghost" size="md" onClick={() => window.location.reload()}>
              Reload application
            </Button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

const fetchDocument = (id: string): Promise<DocumentDetail> =>
  apiGet<DocumentDetail>(`/documents/${id}`)

// Minimal note shape: the section indicator needs the location, the docked
// Notes tab needs enough to show a row.
interface NoteEntry {
  id: string
  section_id: string | null
  content: string
  title?: string | null
}

// Which face of the docked panel is showing.
type PanelTab = "insights" | "ask" | "note" | "practice" | "explain"

// Each face carries the icon its feature already wears elsewhere, so the tab and
// the control that opens it read as one thing: Brain is the section row's
// Practice button and the Recall arm, MessageSquare and StickyNote are the nav
// rail's own Ask and Notes.
const PANEL_TABS: { id: PanelTab; label: string; Icon: LucideIcon }[] = [
  { id: "insights", label: "Insights", Icon: ScrollText },
  { id: "ask", label: "Ask AI", Icon: MessageSquare },
  { id: "note", label: "Notes", Icon: StickyNote },
  { id: "practice", label: "Practice", Icon: Brain },
]

// Explain is not a standing face. It holds the explanation of one passage, so a
// tab offered with nothing behind it opens an empty panel; it joins the bar when
// there is something to read and leaves when that is closed.
const EXPLAIN_TAB: { id: PanelTab; label: string; Icon: LucideIcon } = {
  id: "explain", label: "Explain", Icon: Lightbulb,
}

interface DocumentReaderProps {
  documentId: string
  onBack: () => void
  initialSectionId?: string
  initialChunkId?: string
  /** A note to open in the panel, handed back by the full note page. */
  initialNoteId?: string
  /** The cited passage as words, marked in whichever view renders this document. */
  initialCitationWords?: string[]
  initialPage?: number  // PDF page to navigate to on mount (from citation deep-link)
  initialSearch?: string  // opens the in-doc search bar prefilled (from Map entity deep-link)
}

export function DocumentReader(props: DocumentReaderProps) {
  return (
    <DocumentReaderErrorBoundary key={props.documentId}>
      <DocumentReaderBase {...props} />
    </DocumentReaderErrorBoundary>
  )
}

const EMPTY_WORDS: string[] = []

function DocumentReaderBase({ documentId, onBack, initialSectionId, initialChunkId, initialNoteId, initialCitationWords = EMPTY_WORDS, initialPage, initialSearch }: DocumentReaderProps) {
  const qc = useQueryClient()

  // Reading time exists nowhere else: opening a document and reading it for
  // twenty minutes is one request, so the server would record it as an instant.
  useTimeOnTask("document", documentId)

  const { data: doc, isLoading, isError, refetch } = useQuery({
    queryKey: ["document", documentId],
    queryFn: () => fetchDocument(documentId),
    staleTime: 60_000,
  })

  const sectionListRef = useRef<HTMLDivElement>(null)
  const readerContainerRef = useRef<HTMLDivElement>(null)
  const { attachPanel: attachInsights, ...insights } = useResizablePanel({
    storageKey: "luminary-reader-insights",
    defaultWidth: 460,
    minWidth: 280,
    maxWidth: 900,
  })
  const pdfViewerRef = useRef<PDFViewerHandle>(null)
  const epubViewerRef = useRef<EPUBViewerHandle>(null)

  // A deep link names a passage, which only the Read view can scroll to.
  const hasDeepLink = Boolean(initialSectionId || initialChunkId || initialPage)
  // A page is not a passage: it means something in the PDF viewer and nothing in
  // the Read view, so only a named section or chunk overrides the format.
  const hasPassageLink = Boolean(initialSectionId || initialChunkId)

  // Arriving from a citation, the source gets the room.
  //
  // The insights panel takes roughly a third of the width, and the page is fitted
  // to what is left -- so a cited PDF opened at about 118%, which on a paper is
  // text too small to read, and widening it would only have traded that for
  // sideways scrolling. Collapsing the panel gives the page the width instead, and
  // fit-width follows it.
  //
  // Transient, and deliberately not written to the panel's stored state: the
  // reader did not ask for their layout to change, so reopening it once puts
  // everything back and it stays back.
  const [insightsRestored, setInsightsRestored] = useState(false)
  const citationOwnsScroll = initialCitationWords.length > 0
  // A citation named in place carries the arrival it was named against, so a
  // *new* arrival retires it by identity alone -- no effect syncing one piece
  // of state to another, and no window where the old mark answers the new
  // citation. `savedCitationWords` is state in `Learning.tsx`, so its identity
  // changes only when a citation actually does.
  const [inPlaceCitation, setInPlaceCitation] = useState<InPlaceCitation | null>(null)
  const [citationTrigger, setCitationTrigger] = useState(0)
  const { words: citationWords, page: citationPdfPage, chunkId: citedChunkId } =
    resolveInPlaceCitation(inPlaceCitation, initialCitationWords, initialChunkId ?? null)
  // A phone-width window has no room beside the text, so it opens on the document; the panel
  // then swaps in for it (CSS below) rather than squeezing it. Same transient rule as above.
  const [narrowStart] = useState(() => window.matchMedia?.("(max-width: 639px)").matches ?? false)
  const focusOnCitation = (citationOwnsScroll || narrowStart) && !insightsRestored
  const insightsCollapsed = insights.collapsed || focusOnCitation
  const toggleInsights = useCallback(() => {
    setInsightsRestored(true)
    // Only actually toggle when the panel is where the reader last left it;
    // otherwise this click is undoing the citation focus, not collapsing.
    if (!focusOnCitation) insights.toggle()
  }, [focusOnCitation, insights])

  const {
    leftTab,
    setLeftTab,
    pdfViewVisited,
    setPdfViewVisited,
    bookViewVisited,
    setBookViewVisited,
  } = useReaderTabs({ format: doc?.format, hasDeepLink, hasPassageLink })

  // The explanation the panel is holding. Empty means the face is idle, which
  // is also what unmounts the stream.
  const [explainText, setExplainText] = useState("")
  const [explainMode, setExplainMode] = useState<ExplainMode>("plain")
  const [openNoteEditor, setOpenNoteEditor] = useState<string | null>(null) // section id
  const [docNoteOpen, setDocNoteOpen] = useState(false) // note on the document, no section
  const [openNoteId, setOpenNoteId] = useState<string | null>(initialNoteId ?? null)
  const [highlightsVisible, setHighlightsVisible] = useState(true)
  const [highlightsPanelOpen, setHighlightsPanelOpen] = useState(false)
  const [confirmingHighlightId, setConfirmingHighlightId] = useState<string | null>(null)
  const [pdfCurrentPage, setPdfCurrentPage] = useState(1)
  const pageTimerRef = useRef<ReturnType<typeof setTimeout>>(null)
  
  const handlePageChange = useCallback((page: number) => {
    if (pageTimerRef.current) clearTimeout(pageTimerRef.current)
    pageTimerRef.current = setTimeout(() => {
      setPdfCurrentPage(page)
    }, 100)
  }, [])
  const highlightsPanelRef = useRef<HTMLDivElement>(null)
  const highlightsToggleRef = useRef<HTMLButtonElement>(null)
  const [readSectionId, setReadSectionId] = useState<string | null>(null)
  // tracks which section's goals are shown in ChapterGoalsPanel; null = show all
  const [activeSectionGoals, setActiveSectionGoals] = useState<string | null>(null)
  // Feynman mode — section id the docked session is for; null = no session
  const [feynmanSection, setFeynmanSection] = useState<string | null>(null)
  // Unified "section the user is currently focused on" — set by every section
  // action (Read, Practice, Note, PDF jump, Goals, citation deep-link). Drives
  // the sticky banner in the sections tab and the active-row visual treatment.
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null)
  // A section the learner chose to practise, with no passage selected.
  const [practiceSection, setPracticeSection] = useState<{ id: string; heading: string } | null>(null)
  // A chapter the learner chose to practise at its end (#231).
  const [practiceChapter, setPracticeChapter] = useState<Chapter | null>(null)

  // in-document Cmd+F search state
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchResults, setSearchResults] = useState<DocumentSectionSearchResult[]>([])
  const [searchHitIndex, setSearchHitIndex] = useState(0)
  const [searchMatchIndex, setSearchMatchIndex] = useState(0)
  const [totalSearchMatches, setTotalSearchMatches] = useState(0)
  const [listLimit, setListLimit] = useState(200)
  // Initial query pushed into the in-doc search bar when the Tags tab fires
  // a tag click. Cleared on consumption so subsequent ⌘F opens fresh.
  const [pendingSearchQuery, setPendingSearchQuery] = useState<string>("")
  // The settled term, lifted out of the search bar so the Read view can mark
  // it in the prose. Jumping to a hit that is not visibly marked is why search
  // read as broken there: the section list at least shows a snippet.
  const [searchTerm, setSearchTerm] = useState<string>("")

  const readingPlace = useReadingPlace(documentId, doc?.sections)
  const { readSection, resume: resumePosition, endResume } = readingPlace

  const { canGoBack, backLabel: hookBackLabel, goBack: goBackToSource } = useBackNavigation()
  // DocumentReader falls back to onBack (library list) when no from state is set
  const backLabel = canGoBack ? hookBackLabel : "Back to library"
  const backAction = canGoBack ? goBackToSource : onBack
  const setChatPreload = useAppStore((s) => s.setChatPreload)

  // Header "Delete" -> removes the open document without a trip back to the library.
  const [confirmDelete, setConfirmDelete] = useState(false)
  // Notes are the user's writing: kept as standalone notes unless this is ticked.
  const [deleteNotesToo, setDeleteNotesToo] = useState(false)
  const deleteDocumentMutation = useMutation({
    mutationFn: ({ deleteNotes }: { deleteNotes: boolean; noteCount: number }) =>
      apiDelete(`/documents/${documentId}${deleteNotes ? "?delete_notes=true" : ""}`),
    onSuccess: (_data, { deleteNotes, noteCount }) => {
      void qc.invalidateQueries({ queryKey: ["documents"] })
      void qc.invalidateQueries({ queryKey: ["documents-recent"] })
      void qc.invalidateQueries({ queryKey: ["notes"] })
      toast.success(
        !deleteNotes && noteCount > 0
          ? `Document deleted. ${noteCount} note${noteCount === 1 ? "" : "s"} kept in Notes.`
          : "Document deleted",
      )
      // The document this view is bound to no longer exists, so leave it.
      onBack()
    },
    onError: () => toast.error("Failed to delete document. Please try again."),
  })

  const toggleFavoriteMutation = useMutation({
    mutationFn: (fav: boolean) => toggleDocumentFavorite(documentId, fav),
    onMutate: async (fav: boolean) => {
      await qc.cancelQueries({ queryKey: ["document", documentId] })
      const previousDoc = qc.getQueryData<DocumentDetail>(["document", documentId])
      qc.setQueryData(["document", documentId], (old: DocumentDetail | undefined) =>
        old ? { ...old, is_favorite: fav } : old,
      )
      return { previousDoc }
    },
    onError: (_err, _fav, context) => {
      if (context?.previousDoc) {
        qc.setQueryData(["document", documentId], context.previousDoc)
      }
      toast.error("Failed to update favorite")
    },
    onSuccess: (data, fav) => {
      qc.setQueryData(["document", documentId], (old: DocumentDetail | undefined) =>
        old ? { ...old, is_favorite: data.is_favorite ?? fav } : old,
      )
      void qc.invalidateQueries({ queryKey: ["documents"] })
      void qc.invalidateQueries({ queryKey: ["library-facets"] })
      void qc.invalidateQueries({ queryKey: ["documents-recent"] })
      toast.success(fav ? "Added to favorites" : "Removed from favorites")
    },
  })

  // Audio mini-player state — only active for audio documents
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [audioPlaying, setAudioPlaying] = useState(false)
  const [audioCurrentTime, setAudioCurrentTime] = useState(0)
  const [audioDuration, setAudioDuration] = useState(0)

  // Video player state — only active for video documents
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const isAudio = doc?.kind === "audio"
  const isVideo = doc?.kind === "video"
  const isYouTube = isYouTubeDoc(doc ?? {})

  // Pre-calculate section map for O(1) lookups in highlight loops
  const docFormat = doc?.format
  const docSections = doc?.sections
  const sectionMap = useMemo(() => {
    const m = new Map<string, SectionItem>()
    if (docSections) {
      for (const s of docSections) m.set(s.id, s)
    }
    return m
  }, [docSections])

  // Reading position of each section, so search hits can be stepped through in
  // document order rather than the relevance order the endpoint returns.
  const sectionOrder = useMemo(() => {
    const m = new Map<string, number>()
    ;(docSections ?? []).forEach((s, i) => m.set(s.id, i))
    return m
  }, [docSections])

  // Insights is what the panel has always held; every other face is a workflow
  // that used to open over the passage it is about -- this document's own
  // conversation, its note composer, its flashcards and Feynman session, and an
  // explanation of a selection.
  // Arriving with a note is arriving at the note: the panel opens on it.
  const [insightsTab, setInsightsTab] = useState<PanelTab>(initialNoteId ? "note" : "insights")
  // Where a transient face returns the panel when it closes. One ref for all of
  // them: the last face to take over is the one that has somewhere to go back to.
  const tabBefore = useRef<PanelTab>("insights")
  const showPanel = useCallback((tab: PanelTab) => {
    setInsightsRestored(true)
    if (insightsTab !== tab) tabBefore.current = insightsTab
    setInsightsTab(tab)
  }, [insightsTab, setInsightsRestored, setInsightsTab])
  const openAsk = useCallback(() => { showPanel("ask") }, [showPanel])
  const openNotes = useCallback(() => { showPanel("note") }, [showPanel])
  const openPractice = useCallback(() => { showPanel("practice") }, [showPanel])
  const openChapterPractice = useCallback((chapter: Chapter) => {
    setPracticeChapter(chapter)
    showPanel("practice")
  }, [showPanel])
  const selection = useSelectionWorkflow({
    documentId,
    setChatPreload,
    openAsk,
  })

  // What the docked composer is holding: a section's own note button, a blank
  // note on the document, or one opened from the list.
  const noteCaptureOpen = openNoteEditor !== null || docNoteOpen || openNoteId !== null
  const noteCaptureKey = openNoteEditor
    ? `sec-${openNoteEditor}`
    : docNoteOpen
      ? "doc"
      : openNoteId
        ? `note-${openNoteId}`
        : null
  const closeNoteCapture = useCallback(() => {
    setOpenNoteEditor(null)
    setDocNoteOpen(false)
    setOpenNoteId(null)
    setInsightsTab(tabBefore.current)
  }, [setOpenNoteEditor, setDocNoteOpen, setOpenNoteId, setInsightsTab])

  const {
    sectionTree,
    collapsedParents,
    setCollapsedParents,
    toggleCollapsed,
    isSectionHidden,
  } = useSectionListCollapse(doc?.sections, sectionMap, doc?.id)

  const audioUrl = (isAudio && !isYouTube) ? apiUrl(`/documents/${documentId}/audio`) : null
  const videoUrl = isVideo ? apiUrl(`/documents/${documentId}/video`) : null

  function handleAudioPlayPause() {
    const el = audioRef.current
    if (!el) return
    if (audioPlaying) {
      el.pause()
      setAudioPlaying(false)
    } else {
      void el.play()
      setAudioPlaying(true)
    }
  }

  function handleAudioSeek(t: number) {
    const el = audioRef.current
    if (!el) return
    el.currentTime = t
    setAudioCurrentTime(t)
  }

  function seekAndPlay(t: number) {
    const el = audioRef.current
    if (!el) return
    el.currentTime = t
    void el.play()
    setAudioPlaying(true)
  }

  function seekAndPlayVideo(t: number) {
    const el = videoRef.current
    if (!el) return
    el.currentTime = t
    void el.play()
  }

  // Scroll to initialSectionId once document sections are loaded.
  //
  // A citation owns the scroll instead. Both this and the Read-tab effect below
  // put the section *heading* at the top of the port, which for a chapter-length
  // section leaves the cited passage off screen -- and being armed by the same
  // navigation, they fire last and undo the centring. The passage is inside this
  // section anyway, so landing on it lands here.
  useEffect(() => {
    if (!initialSectionId || !doc || citationOwnsScroll) return
    // Wait a tick for DOM to update after doc is available
    const timer = setTimeout(() => {
      const el = document.querySelector(`[data-section-id="${initialSectionId}"]`)
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" })
      }
    }, 100)
    return () => clearTimeout(timer)
  }, [initialSectionId, doc, citationOwnsScroll])

  // Explicit scroll when switching to the Read tab from a section.
  //
  // Suppressed when a citation owns the scroll (arrival or clicked in docked chat)
  // because a citation marks an exact passage within the section, and scrolling
  // the section to block: "start" pushes the cited mark off screen.
  useEffect(() => {
    if (
      leftTab === "read" &&
      readSectionId &&
      !searchOpen &&
      citationWords.length === 0
    ) {
      const timer = setTimeout(() => {
        const el = document.getElementById(`read-sec-${readSectionId}`)
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" })
        }
      }, 150)
      return () => clearTimeout(timer)
    }
  }, [leftTab, readSectionId, citationWords.length, searchOpen])

  // Keep activeSectionId in sync with whichever per-action state was most
  // recently touched. Priority: Feynman > Read > Goals > Note editor.
  useEffect(() => {
    const next = feynmanSection ?? readSectionId ?? activeSectionGoals ?? openNoteEditor
    if (next) setActiveSectionId(next)
  }, [feynmanSection, readSectionId, activeSectionGoals, openNoteEditor])


  // Scroll the active section card into view inside the sections list.
  // If any ancestor is collapsed, expand the chain first so the target row
  // actually exists in the DOM before we try to scroll to it. The retry loop
  // handles the case where the sections tab was just mounted and the row
  // hasn't appeared in the DOM yet.
  const scrollActiveSectionIntoView = useCallback((sid: string) => {
    const sec = sectionMap.get(sid)
    if (sec) {
      const ancestors: string[] = []
      let pid = sec.parent_section_id
      while (pid) {
        ancestors.push(pid)
        pid = sectionMap.get(pid)?.parent_section_id ?? null
      }
      const collapsedAncestors = ancestors.filter((a) => collapsedParents.has(a))
      if (collapsedAncestors.length > 0) {
        setCollapsedParents((prev) => {
          const next = new Set(prev)
          for (const a of collapsedAncestors) next.delete(a)
          return next
        })
      }
    }

    function attempt(tries: number) {
      const container = sectionListRef.current
      const el = container?.querySelector<HTMLElement>(
        `[data-section-id="${CSS.escape(sid)}"]`,
      )
      if (!container || !el) {
        if (tries < 20) requestAnimationFrame(() => attempt(tries + 1))
        return
      }
      // Center the row within the section list container directly instead of
      // relying on Element.scrollIntoView (which can choose the wrong scroll
      // ancestor, especially when a sticky banner sits at the top).
      const containerRect = container.getBoundingClientRect()
      const elRect = el.getBoundingClientRect()
      const target =
        container.scrollTop +
        (elRect.top - containerRect.top) -
        containerRect.height / 2 +
        elRect.height / 2
      container.scrollTo({ top: Math.max(0, target), behavior: "smooth" })
      el.classList.add("ring-2", "ring-primary", "transition-shadow")
      window.setTimeout(() => {
        el.classList.remove("ring-2", "ring-primary", "transition-shadow")
      }, 1500)
    }
    attempt(0)
  }, [sectionMap, collapsedParents])

  // When goBack switches tabs, the target tab's DOM is not yet mounted, so
  // scrolling has to wait until React commits the new tab. We park the
  // intended scroll target in a ref and let an effect fire it after render.
  const pendingScrollRef = useRef<string | null>(null)

  const navigateToPlace = useCallback((prev: ReaderPlace) => {
    if (prev.sectionId) {
      setActiveSectionId(prev.sectionId)
      setReadSectionId(prev.sectionId)
      if (prev.tab === "sections") {
        pendingScrollRef.current = prev.sectionId
      }
    }
    if (prev.tab === "pdfview") {
      setPdfViewVisited(true)
      if (prev.pdfPage) {
        // Defer until the PDF view has had a chance to mount on tab switch.
        window.setTimeout(() => pdfViewerRef.current?.goToPage(prev.pdfPage as number), 50)
      }
    }
    if (prev.tab === "bookview") {
      setBookViewVisited(true)
    }
    setLeftTab(prev.tab)
  }, [setLeftTab, setPdfViewVisited, setBookViewVisited])

  const { historyDepth, pushHistory, goBack } = useReaderHistory({
    currentPlace: {
      tab: leftTab,
      sectionId: activeSectionId,
      pdfPage: leftTab === "pdfview" ? pdfCurrentPage : null,
    },
    navigateTo: navigateToPlace,
  })

  // Reading a section: from its row in the list, or from a note that was taken
  // there. Pushes "Sections tab focused on this section" as the
  // place-to-return-to, so Back scrolls back to that exact row.
  const goToSection = useCallback((sid: string) => {
    const sec = sectionMap.get(sid)
    pushHistory({ tab: "sections", sectionId: sid, pdfPage: null })
    setInPlaceCitation(null)
    setReadSectionId(sid)
    if (docFormat === "pdf" && sec && sec.page_start > 0) {
      setPdfViewVisited(true)
      setLeftTab("pdfview")
      pdfViewerRef.current?.goToPage(sec.page_start)
      return
    }
    setLeftTab("read")
  }, [sectionMap, pushHistory, setLeftTab, setPdfViewVisited, docFormat])

  // Fire the pending scroll once the Sections tab has actually rendered.
  // scrollActiveSectionIntoView itself retries with RAF until the row exists
  // in the DOM, so no setTimeout is required here.
  useEffect(() => {
    if (leftTab !== "sections" || !pendingScrollRef.current) return
    const sid = pendingScrollRef.current
    pendingScrollRef.current = null
    scrollActiveSectionIntoView(sid)
  }, [leftTab, scrollActiveSectionIntoView])


  // The tab a document opens on: its own viewer for PDF and EPUB, the Read
  // view for a deep link and for every other format.
  useEffect(() => {
    if (!doc) return
    const tab = readerLandingTab(doc.format, hasDeepLink)
    if (initialSectionId) setReadSectionId(initialSectionId)
    if (tab === "pdfview") setPdfViewVisited(true)
    if (tab === "bookview") setBookViewVisited(true)
    setLeftTab(tab)
  }, [doc?.format, initialSectionId, initialPage]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch notes for this document so dot indicators persist across reloads
  const { data: docNotes, isError: notesError, isLoading: notesLoading } = useQuery<NoteEntry[]>({
    queryKey: ["notes-for-doc", documentId],
    queryFn: () => apiGet<NoteEntry[]>("/notes", { document_id: documentId }),
    staleTime: 30_000,
  })

  // Auto-collection for this document: used to lock the collection chip
  // when capturing a note from a selection.
  const { data: autoCollection } = useQuery<{ id: string } | null>({
    queryKey: ["auto-collection-by-doc", documentId],
    queryFn: async () => {
      try {
        return await apiGet<{ id: string }>(`/collections/by-document/${documentId}`)
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null
        throw err
      }
    },
    staleTime: 60_000,
  })

  // Fetch annotations for highlight reconstruction and panel
  const {
    data: docAnnotations,
  } = useQuery<AnnotationItem[]>({
    queryKey: ["annotations-for-doc", documentId],
    queryFn: () =>
      apiGet<AnnotationItem[]>("/annotations", { document_id: documentId }),
    staleTime: 30_000,
  })

  // Fetch objective progress for mini rings on section headers
  const { data: progressData } = useQuery<{
    by_chapter: { section_id: string; progress_pct: number }[]
  }>({
    queryKey: ["doc-progress", documentId],
    queryFn: async () => {
      try {
        return await apiGet<{
          by_chapter: { section_id: string; progress_pct: number }[]
        }>(`/documents/${documentId}/progress`)
      } catch {
        return { by_chapter: [] }
      }
    },
    staleTime: 60_000,
  })

  const progressBySectionId = useMemo(
    () => new Map((progressData?.by_chapter ?? []).map((c) => [c.section_id, c.progress_pct])),
    [progressData],
  )

  // derived set of section IDs that have a search hit (O(1) lookup)
  const searchHitSectionIds = useMemo(
    () => new Set(searchResults.map((r) => r.section_id)),
    [searchResults],
  )

  // Group annotations by section for O(1) retrieval in section list
  const annotationsBySection = useMemo(() => {
    const m = new Map<string, AnnotationItem[]>()
    if (docAnnotations) {
      for (const ann of docAnnotations) {
        const list = m.get(ann.section_id) || []
        list.push(ann)
        m.set(ann.section_id, list)
      }
    }
    return m
  }, [docAnnotations])

  // Pre-calculate search snippet map for O(1) retrieval
  const searchSnippetMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of searchResults) {
      if (r.snippet) m.set(r.section_id, r.snippet)
    }
    return m
  }, [searchResults])

  const closeReaderSearch = useCallback(() => {
    setSearchOpen(false)
    setSearchResults([])
    setSearchHitIndex(0)
    setSearchMatchIndex(0)
    setTotalSearchMatches(0)
    setSearchTerm("")
  }, [])

  const handleSearchMatchReport = useCallback((total: number, sectionId: string | null) => {
    setTotalSearchMatches(total)
    if (!searchOpen || citationWords.length > 0) return
    if (sectionId) {
      const idx = searchResults.findIndex((r) => r.section_id === sectionId)
      if (idx >= 0 && idx !== searchHitIndex) {
        setSearchHitIndex(idx)
      }
      if (sectionId !== readSectionId) {
        setReadSectionId(sectionId)
        setActiveSectionId(sectionId)
      }
    }
  }, [searchResults, searchHitIndex, readSectionId, searchOpen, citationWords.length])

  // The search belongs to the document, not to one tab. The bar is rendered
  // once above both panes, so Sections and Read each keep it where the reader
  // already is -- opening it used to switch tabs to reach it. The PDF viewer
  // owns Cmd+F on its own tab, so a bare keypress there is left alone; a
  // query-carrying open (deep link, tag click) still needs somewhere to land,
  // so it moves off pdfview/bookview.
  const openReaderSearch = useCallback((query?: string) => {
    if (leftTab === "pdfview" && query === undefined) return
    if (leftTab !== "sections" && leftTab !== "read") setLeftTab("read")
    if (query !== undefined) setPendingSearchQuery(query)
    setInPlaceCitation(null)
    setSearchOpen(true)
  }, [leftTab, setLeftTab])

  useReaderKeyboardShortcuts({
    onBack: goBack,
    onOpenSearch: openReaderSearch,
    onCloseSearch: closeReaderSearch,
    searchOpen,
  })

  useEffect(() => {
    if (leftTab !== "sections" && leftTab !== "read" && searchOpen) closeReaderSearch()
  }, [leftTab, searchOpen, closeReaderSearch])

  // Map entity deep-link (?search=) -> open the in-doc search bar prefilled
  // once the document is loaded. Idempotent (no ref guard) so StrictMode's
  // double-invoke is harmless; pendingSearchQuery is cleared on consumption.
  useEffect(() => {
    const query = initialSearch?.trim()
    if (!query || !doc) return
    if (doc.format === "pdf" && leftTab === "pdfview") {
      // PDFViewer receives initialSearch prop directly and searches PDF natively
      return
    }
    openReaderSearch(query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSearch, doc, leftTab])

  // Tags-tab click -> open in-doc search with the tag's surface form prefilled.
  // Listens on window so the panel doesn't need a prop drilled through SummaryPanel.
  // Depends on openReaderSearch (re-registers on tab change) so the tab-landing
  // check inside it never reads a leftTab captured at mount.
  useEffect(() => {
    function onDocSearch(e: Event) {
      const detail = (e as CustomEvent<{ query?: string }>).detail
      const query = detail?.query?.trim()
      if (!query) return
      openReaderSearch(query)
    }
    window.addEventListener("luminary:doc-search", onDocSearch)
    return () => window.removeEventListener("luminary:doc-search", onDocSearch)
  }, [openReaderSearch])

  // Scroll the current hit into view when hitIndex or results change.
  //
  // The pane matters. ReadView stays mounted and CSS-hidden on every tab, and
  // it renders `data-section-id` *earlier in the DOM* than the section list, so
  // a bare `document.querySelector` always resolved to the hidden Read pane --
  // which is why stepping through hits on the Sections tab appeared to do
  // nothing at all. Each tab is therefore addressed by its own handle:
  // `read-sec-<id>` belongs only to ReadView, and the section list is queried
  // through its own container ref.
  // On Read the hit is handed to ReadView as its target (below), which widens
  // its own window and scrolls -- a hit past the rendered window has no element
  // to scroll to yet. Only the section list is scrolled from here.
  useEffect(() => {
    if (leftTab !== "sections" || searchResults.length === 0) return
    const targetId = searchResults[searchHitIndex]?.section_id
    if (targetId) scrollActiveSectionIntoView(targetId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchHitIndex, searchResults, leftTab])

  // The section ReadView should show: a search hit while searching, otherwise
  // whatever a citation or resume link pointed at.
  const searchHitSectionId = searchResults[searchHitIndex]?.section_id ?? null
  const readTargetSectionId =
    searchOpen && searchHitSectionId && citationWords.length === 0
      ? searchHitSectionId
      : readSectionId

  function handleStudyClick(sid: string) {
    setPracticeSection({ id: sid, heading: sectionMap.get(sid)?.heading ?? "" })
    openPractice()
  }

  // Fetch FSRS fragility heatmap for section coloring
  const { data: heatmapData } = useQuery<Record<string, SectionHeatmapItem>>({
    queryKey: ["section-heatmap", documentId],
    queryFn: async () => {
      try {
        const data = await apiGet<{
          heatmap: Record<string, SectionHeatmapItem>
        }>("/study/section-heatmap", { document_id: documentId })
        return data.heatmap
      } catch {
        return {}
      }
    },
    staleTime: 60_000,
  })

  // Map of section_id -> ISO timestamp of most recent Feynman session.
  // Powers the "last practiced" badge in the section list.
  const { data: lastPracticedBySection } = useQuery<Map<string, string>>({
    queryKey: ["feynman-sessions-by-section", documentId],
    queryFn: () =>
      loadLastPracticed ? loadLastPracticed(documentId) : new Map<string, string>(),
    enabled: !!loadLastPracticed,
    staleTime: 30_000,
  })

  // Derive the set of section IDs that have at least one note
  const notedSections = useMemo(
    () => new Set((docNotes ?? []).map((n) => n.section_id).filter((id): id is string => id !== null && id !== undefined)),
    [docNotes],
  )

  // Track reading progress via IntersectionObserver (3-second dwell per section)
  useReadingProgress(documentId, doc?.sections.length ?? 0, readerContainerRef)
  const chapterEnd = useChapterEndOffer(documentId)
  const chapterPretest = useChapterPretest(documentId)
  const { reach: reachChapterEnd } = chapterEnd
  const { reach: reachChapterStart } = chapterPretest
  const reachPlace = useCallback(
    (place: ChapterPlace) => {
      reachChapterEnd(place)
      reachChapterStart(place)
    },
    [reachChapterEnd, reachChapterStart],
  )
  // The section the reader's own scrolling last reached; a revealed source never moves it.
  const readingSectionRef = useRef<string | null>(null)
  // Read at send time by the docked chat's Study mode: the section a question is about.
  const readingSectionNow = useCallback(() => readingSectionRef.current, [])
  const onReadSection = useCallback(
    (sectionId: string) => {
      if (leftTab !== "read") return
      readingSectionRef.current = sectionId
      reachPlace({ sectionId })
      readSection(sectionId)
    },
    [leftTab, reachPlace, readSection],
  )
  useEffect(() => {
    if (leftTab === "pdfview") reachPlace({ page: pdfCurrentPage })
  }, [leftTab, pdfCurrentPage, reachPlace])

  const handleResume = () => {
    if (!resumePosition) return
    endResume()
    const { last_pdf_page: page, last_section_id: sectionId } = resumePosition
    const epubPlace = epubPlaceOf(resumePosition.last_epub_chapter_index, resumePosition.last_epub_block_index)
    if (page != null && doc?.format === "pdf") {
      setPdfViewVisited(true)
      setLeftTab("pdfview")
      window.setTimeout(() => pdfViewerRef.current?.goToPage(page), 50)
    } else if (epubPlace && doc?.format === "epub") {
      setBookViewVisited(true)
      setLeftTab("bookview")
      window.setTimeout(() => epubViewerRef.current?.goTo(epubPlace), 50)
    } else if (sectionId) {
      document.querySelector(`[data-section-id="${CSS.escape(sectionId)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" })
    }
  }

  const resolveSourceRef = useCallback(
    (node: Node) => {
      // The chunk, when the view has one: a transcript renders chunk by chunk,
      // and the moment a note came from lives on that row.
      const chunkId = resolveChunkFromDom(node)
      const fromDom = resolveFromDom(node)
      if (fromDom) return { sectionId: fromDom, documentId, documentTitle: doc?.title ?? "", chunkId }
      if (doc?.format === "pdf" && doc.sections.length > 0) {
        const page = resolvePdfPageFromDom(node) ?? pdfCurrentPage
        const fromPdf = resolvePdfFallback(doc.sections, page)
        if (fromPdf) return { sectionId: fromPdf, documentId, documentTitle: doc?.title ?? "", pageNumber: page }
      }
      return { sectionId: undefined, documentId, documentTitle: doc?.title ?? "" }
    },
    [doc, pdfCurrentPage, documentId],
  )

  const handleExplain = useCallback((text: string, mode: ExplainMode) => {
    setExplainText(text)
    setExplainMode(mode)
    showPanel("explain")
  }, [setExplainText, setExplainMode, showPanel])

  const closeExplain = useCallback(() => {
    setExplainText("")
    setInsightsTab(tabBefore.current)
  }, [setExplainText, setInsightsTab])

  const panelTabs = useMemo(
    () => (explainText ? [...PANEL_TABS, EXPLAIN_TAB] : PANEL_TABS),
    [explainText],
  )

  // `closeExplain` restores the previous face when the panel's own close is
  // used. This covers every other way the text can go -- a new selection
  // explained then dismissed, a document swapped underneath -- so the panel is
  // never left showing a tab the bar no longer offers.
  useEffect(() => {
    if (insightsTab === "explain" && !explainText) {
      setInsightsTab(tabBefore.current === "explain" ? "insights" : tabBefore.current)
    }
  }, [insightsTab, explainText])

  // A section's Practice button opens the session in the panel, not over it.
  const openFeynman = useCallback((sectionId: string) => {
    setFeynmanSection(sectionId)
    showPanel("practice")
  }, [setFeynmanSection, showPanel])

  const closeFeynman = useCallback(() => {
    const sid = feynmanSection
    setFeynmanSection(null)
    setInsightsTab(tabBefore.current)
    if (sid) {
      // Push so Back returns to whatever tab the session was opened from.
      if (leftTab !== "sections") pushHistory()
      setLeftTab("sections")
      scrollActiveSectionIntoView(sid)
    }
  }, [feynmanSection, leftTab, pushHistory, setLeftTab, scrollActiveSectionIntoView,
      setFeynmanSection, setInsightsTab])

  // Revealing a card's answer puts the document on the passage it came from.
  // This is the whole reason to practise inside the reader: the answer and its
  // source end up on screen together.
  const revealCardSource = useCallback((sid: string) => {
    closeReaderSearch()
    if (leftTab === "read" && readSectionId === sid) {
      // Already the read target, so the target effect will not re-fire; the
      // learner has usually scrolled away by now and is asking to go back.
      document
        .getElementById(`read-sec-${sid}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" })
      return
    }
    if (leftTab !== "read") {
      pushHistory()
      setLeftTab("read")
    }
    setReadSectionId(sid)
  }, [leftTab, readSectionId, pushHistory, setLeftTab, setReadSectionId, closeReaderSearch])

  // A chapter run ends where the reader was reading, not at the last card's source (#231).
  const [chapterReturn] = useState(createPracticeReturn)
  const revealChapterCardSource = useCallback((sid: string) => {
    chapterReturn.hold({
      tab: leftTab,
      sectionId: readingSectionRef.current ?? readSectionId ?? doc?.sections[0]?.id ?? null,
    })
    revealCardSource(sid)
  }, [chapterReturn, leftTab, readSectionId, doc?.sections, revealCardSource])
  const closeChapterPractice = useCallback(() => {
    setPracticeChapter(null)
    const spot = chapterReturn.release()
    if (spot?.tab === "read" && spot.sectionId) revealCardSource(spot.sectionId)
    else if (spot && spot.tab !== leftTab) setLeftTab(spot.tab)
  }, [chapterReturn, leftTab, revealCardSource, setLeftTab])

  // A citation clicked in the docked conversation is answered beside it rather
  // than by routing, so the marked passage is state and not only the arrival
  // prop. `citationOwnsScroll` stays keyed on arrival: it stands down the three
  // mount effects, which have long since fired by the time this changes.
  const revealCitation = useCallback((c: SourceCitation) => {
    if (c.document_id !== documentId) return false
    closeReaderSearch()
    const target = buildCitationTarget(c)
    pushHistory()
    setInPlaceCitation({
      against: initialCitationWords,
      words: target.words,
      page: c.pdf_page_number ?? null,
      chunkId: target.chunkId,
    })
    setCitationTrigger((n) => n + 1)
    if (doc?.format === "pdf" && c.pdf_page_number) {
      setLeftTab("pdfview")
      setPdfViewVisited(true)
      pdfViewerRef.current?.goToPage(c.pdf_page_number)
    } else {
      setLeftTab("read")
      if (c.section_id) setReadSectionId(c.section_id)
    }
    return true
  }, [documentId, doc, initialCitationWords, pushHistory, setLeftTab, setReadSectionId, closeReaderSearch])

  const navigateToHighlight = useCallback((ann: AnnotationItem) => {
    closeReaderSearch()
    pushHistory()
    if (doc?.format === "pdf" && ann.page_number) {
      setLeftTab("pdfview")
      setPdfViewVisited(true)
      pdfViewerRef.current?.goToPage(ann.page_number)
    } else {
      setLeftTab("read")
      setReadSectionId(ann.section_id)
    }
    setHighlightsPanelOpen(false)
  }, [doc, pushHistory])

  // Confirmed inline, not with confirm(): the desktop webview answers every
  // native dialog with false, so the delete never ran there.
  const handleDeleteHighlight = useCallback(async (id: string) => {
    setConfirmingHighlightId(null)
    try {
      await apiDelete(`/annotations/${id}`)
      void qc.invalidateQueries({ queryKey: ["annotations-for-doc", documentId] })
      toast.success("Highlight removed")
    } catch {
      toast.error("Could not remove highlight")
    }
  }, [documentId, qc])

  const [confirmingNoteId, setConfirmingNoteId] = useState<string | null>(null)
  async function handleDeleteNote(id: string) {
    setConfirmingNoteId(null)
    try {
      await deleteNote(id)
      void qc.invalidateQueries({ queryKey: ["notes-for-doc", documentId] })
      void qc.invalidateQueries({ queryKey: ["notes"] })
      toast.success("Note deleted")
    } catch {
      toast.error("Could not delete note")
    }
  }

  useEffect(() => {
    if (!highlightsPanelOpen) return
    function handleClick(e: MouseEvent) {
      if (
        highlightsPanelRef.current?.contains(e.target as Node) ||
        highlightsToggleRef.current?.contains(e.target as Node)
      ) return
      setHighlightsPanelOpen(false)
    }
    document.addEventListener("mousedown", handleClick)
    return () => {
      document.removeEventListener("mousedown", handleClick)
      setConfirmingHighlightId(null)
    }
  }, [highlightsPanelOpen])


  // Use virtualization for the section list if it's very large.
  const renderedSectionItems = useMemo(() => {
    if (!doc?.sections) return null
    // Filter out sections whose ancestor is collapsed *before* slicing, so
    // virtualization counts visible rows (not raw section count).
    const visible = doc.sections.filter((s) => !isSectionHidden(s))
    const sectionsToRender = visible.slice(0, listLimit)

    return sectionsToRender.map((section) => {
      const hasNote = notedSections.has(section.id)
      const heatmapItem = heatmapData?.[section.id] ?? null
      
      return (
        <SectionListItem
          key={section.id}
          section={section}
          doc={doc}
          isAudio={isAudio}
          isVideo={isVideo}
          isYouTube={isYouTube}
          hasNote={hasNote}
          heatmapItem={heatmapItem}
          searchHit={searchHitSectionIds.has(section.id)}
          searchSnippet={searchSnippetMap.get(section.id)}
          progressPct={progressBySectionId.get(section.id)}
          annotations={annotationsBySection.get(section.id) ?? []}
          feynmanEnabled={FEYNMAN_VISIBLE && doc.kind === "technical"}
          isActive={activeSectionId === section.id}
          lastPracticedAt={lastPracticedBySection?.get(section.id)}
          childCount={sectionTree.descendantCount.get(section.id) ?? 0}
          isCollapsed={collapsedParents.has(section.id)}
          onToggleCollapsed={toggleCollapsed}
          onRead={goToSection}
          onPdfJump={(p) => {
            // The page anchor lives on a specific section — return to it.
            pushHistory({ tab: "sections", sectionId: section.id, pdfPage: null })
            setPdfViewVisited(true)
            setLeftTab("pdfview")
            pdfViewerRef.current?.goToPage(p)
          }}
          onMediaJump={(t) => isAudio ? seekAndPlay(t) : seekAndPlayVideo(t)}
          onToggleNote={(sid) => {
            setOpenNoteEditor(openNoteEditor === sid ? null : sid)
            if (openNoteEditor !== sid) openNotes()
          }}
          onFeynman={openFeynman}
          onPrefetchFeynman={(sid) => prefetchFeynmanSummary(doc.id, sid)}
          onShowGoals={(sid) => setActiveSectionGoals(activeSectionGoals === sid ? null : sid)}
        />
      )
    })
  }, [
    doc,
    isAudio,
    isVideo,
    isYouTube,
    notedSections,
    openNoteEditor,
    heatmapData,
    searchHitSectionIds,
    searchSnippetMap,
    progressBySectionId,
    annotationsBySection,
    activeSectionGoals,
    activeSectionId,
    lastPracticedBySection,
    sectionMap,
    sectionTree,
    collapsedParents,
    toggleCollapsed,
    isSectionHidden,
    listLimit,
    goToSection,
    openNotes,
  ])

  if (isLoading) {
    return (
      <div className="flex h-full gap-6 p-6">
        <div className="flex w-3/5 flex-col gap-4">
          <div className="h-8 animate-pulse rounded bg-muted" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-muted" />
          <div className="flex-1 space-y-3">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="h-14 animate-pulse rounded bg-muted" />
            ))}
          </div>
        </div>
        <div className="w-2/5">
          <div className="h-32 animate-pulse rounded bg-muted" />
        </div>
      </div>
    )
  }

  if (isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <p className="text-body text-ink-2">
          Couldn't load this document. The backend may be starting up or unreachable.
        </p>
        <div className="flex items-center gap-3">
          <Button variant="primary" size="md" onClick={() => void refetch()}>
            Retry
          </Button>
          <Button size="md" onClick={onBack}>
            Back to library
          </Button>
        </div>
      </div>
    )
  }

  if (!doc) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-sm text-muted-foreground">Document not found.</p>
      </div>
    )
  }

  const Icon = KIND_ICONS[doc.kind]

  const renderedHighlightItems = (docAnnotations ?? []).map((ann) => {
    const sectionHeading = sectionMap.get(ann.section_id)?.heading ?? ""
    return (
      <li key={ann.id} className="group flex items-start gap-2 px-3 py-2 hover:bg-hover/60">
        <span aria-hidden className={cn("mt-1 size-2.5 shrink-0 rounded-full", COLOR_CLASSES[ann.color] ?? COLOR_CLASSES.yellow)} />
        <Button
          variant="ghost"
          onClick={() => navigateToHighlight(ann)}
          className={cn(ROW_BUTTON, "flex-col items-stretch gap-0 rounded-sm px-0 py-0 hover:bg-transparent")}
        >
          <span className="truncate text-caption text-ink-1" title={ann.selected_text}>
            {ann.selected_text.length > 50 ? `${ann.selected_text.slice(0, 50)}...` : ann.selected_text}
          </span>
          {sectionHeading && (
            <span className="truncate text-eyebrow tracking-normal text-ink-2">{sectionHeading}</span>
          )}
        </Button>
        {confirmingHighlightId === ann.id ? (
          <span className="flex shrink-0 items-center gap-1">
            <Button onClick={() => setConfirmingHighlightId(null)} className={TINY_ACTION}>
              Keep
            </Button>
            <Button variant="danger" onClick={() => void handleDeleteHighlight(ann.id)} className={TINY_ACTION}>
              Remove
            </Button>
          </span>
        ) : (
          <IconButton
            label="Remove highlight"
            onClick={() => setConfirmingHighlightId(ann.id)}
            className="size-5 shrink-0 opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3"
          >
            <Trash2 />
          </IconButton>
        )}
      </li>
    )
  })

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Back button + Compare my notes */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2 sm:px-6">
        <div className="flex min-w-0 items-center gap-1">
          <Button variant="ghost" onClick={backAction} className={cn(HEADER_ACTION, "min-w-0")}>
            <ArrowLeft aria-hidden />
            <span className="truncate">{backLabel}</span>
          </Button>
          <span aria-hidden className="text-ink-3">·</span>
          <Button
            variant="ghost"
            onClick={goBack}
            disabled={historyDepth === 0}
            title={historyDepth === 0 ? "No previous view" : "Back to previous view (Cmd/Ctrl+[)"}
            className={HEADER_ACTION}
          >
            <ChevronLeft aria-hidden />
            Back
          </Button>
        </div>
        <div data-testid="reader-header-actions" className="flex shrink-0 items-center gap-2">
          {/* Practice and Chat used to sit here and did nothing the panel's own
              tabs do not: both showed a face already in the tab bar, and
              Practice's extra trick -- arming the whole document -- is the
              panel's own "Use the whole document" control. */}
          <Button
            onClick={() => toggleFavoriteMutation.mutate(!doc.is_favorite)}
            aria-label={doc.is_favorite ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={Boolean(doc.is_favorite)}
            title={doc.is_favorite ? "Remove from favorites" : "Add to favorites"}
            className={cn(HEADER_BUTTON, doc.is_favorite ? "text-caution" : "text-ink-2 hover:text-caution")}
          >
            <Star aria-hidden className={cn(doc.is_favorite && "fill-current")} />
            <span className="hidden sm:inline">{doc.is_favorite ? "Favorited" : "Favorite"}</span>
          </Button>
          <div className="relative">
            <Button
              onClick={() => {
                setConfirmDelete((open) => !open)
                setDeleteNotesToo(false)
              }}
              aria-expanded={confirmDelete}
              title="Delete this document"
              className={cn(HEADER_BUTTON, "text-ink-2 hover:border-danger/40 hover:text-danger")}
            >
              <Trash2 aria-hidden />
              <span className="hidden sm:inline">Delete</span>
            </Button>
            {confirmDelete && (
              <div className="absolute right-0 top-full z-50 mt-2 w-72 rounded-lg border border-danger/30 bg-raised px-3 py-2.5 shadow-overlay">
                <p className="mb-2 text-caption text-ink-1">
                  Delete <span className="font-semibold">{humanizeTitle(doc.title)}</span>?
                </p>
                <p className="mb-2 text-caption text-ink-2">
                  This deletes the uploaded file, its highlights, cards and
                  search index. It cannot be undone.
                  {(docNotes?.length ?? 0) > 0 && !deleteNotesToo &&
                    " Your notes on it are kept in Notes."}
                </p>
                {(docNotes?.length ?? 0) > 0 && (
                  <label className="mb-2 flex items-center gap-2 text-caption text-ink-1">
                    <input
                      type="checkbox"
                      checked={deleteNotesToo}
                      onChange={(e) => setDeleteNotesToo(e.target.checked)}
                    />
                    Also delete my {docNotes?.length} note{docNotes?.length === 1 ? "" : "s"}
                  </label>
                )}
                <div className="flex justify-end gap-2">
                  <Button
                    onClick={() => {
                      setConfirmDelete(false)
                      setDeleteNotesToo(false)
                    }}
                    className="h-7 px-2.5 text-caption"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setConfirmDelete(false)
                      deleteDocumentMutation.mutate({
                        deleteNotes: deleteNotesToo,
                        noteCount: docNotes?.length ?? 0,
                      })
                    }}
                    disabled={deleteDocumentMutation.isPending}
                    className="h-7 px-2.5 text-caption"
                  >
                    {deleteDocumentMutation.isPending ? "Deleting..." : "Delete"}
                  </Button>
                </div>
              </div>
            )}
          </div>
          {(docNotes?.length ?? 0) > 0 && (
            // The notes on this document are in the panel beside it, not on another page.
            <Button onClick={openNotes} title="Notes on this document" className="h-7 gap-1.5 rounded-full px-2.5 text-caption [&_svg]:size-3">
              <StickyNote aria-hidden />
              {docNotes?.length ?? 0}<span className="hidden sm:inline"> note{(docNotes?.length ?? 0) === 1 ? "" : "s"}</span>
            </Button>
          )}
          {(docNotes?.length ?? 0) >= 3 && (
            <Button
              onClick={() => {
                setChatPreload({
                  text: "compare my notes with this book",
                  documentId,
                  autoSubmit: true,
                  threadKey: docThreadKey(documentId),
                })
                openAsk()
              }}
              className={cn(HEADER_BUTTON, "hidden md:inline-flex")}
            >
              <GitCompareArrows aria-hidden />
              Compare my notes
            </Button>
          )}
        </div>
      </div>

      {/* Two-panel layout; capturing a note docks into the panel, over nothing */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Left panel — 60%; relative for SelectionActionBar absolute positioning */}
        <div
          ref={readerContainerRef}
          className={cn("relative flex min-w-0 flex-1 flex-col overflow-hidden", !insightsCollapsed && "max-sm:hidden")}
        >
          {/* Fixed to the window, so it shows over every tab. */}
          {chapterEnd.offer && (
            <ChapterEndPrompt
              documentId={documentId}
              chapter={chapterEnd.offer}
              onPractice={openChapterPractice}
              onDismiss={chapterEnd.dismiss}
            />
          )}
          {/* One dialog at a time: the end of the last chapter outranks the start of this one. */}
          {!chapterEnd.offer && chapterPretest.pretest && (
            <ChapterPretest
              pretest={chapterPretest.pretest}
              onJumpToSource={revealCardSource}
              onClose={chapterPretest.close}
            />
          )}

          {/* Document header — hidden in PDF/Book view to maximise canvas area.
              The ingestion diagnostics grid (chunk/vector/entity counts) is a
              processing-health readout, not reading chrome: it stays on Sections,
              where it sits next to the structure it describes, and is hidden on
              Read so opening a document to read it doesn't put a stats dashboard
              above the text. */}
          {leftTab !== "pdfview" && leftTab !== "bookview" && (
            <>
              <div className="px-4 py-4 sm:px-6">
                <h1 className="text-h3 font-semibold text-ink-1">{humanizeTitle(doc.title)}</h1>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-caption text-ink-2">
                  <Icon aria-hidden size={14} />
                  <span>{KIND_LABELS[doc.kind]}</span>
                  <span>·</span>
                  <span>{formatWordCount(doc.word_count)}</span>
                  <span>·</span>
                  <span>{relativeDate(doc.created_at)}</span>
                </div>
                {leftTab === "sections" && (
                  <div className="mt-3">
                    <IngestionHealthPanel documentId={documentId} stage={doc.stage} />
                  </div>
                )}
              </div>

              {/* Resume banner — shown once per session when a saved position exists */}
              {resumePosition && (
                <ResumeBanner
                  position={resumePosition}
                  onResume={handleResume}
                  onDismiss={endResume}
                />
              )}
            </>
          )}

          {/* Left panel tab bar — Sections / Read / PDF View (PDF only) / Book View (EPUB only) + highlight toggle */}
          <div role="tablist" aria-label="Reading view" className="flex border-b border-hairline">
            {(doc.format === "pdf"
              ? (["sections", "read", "pdfview"] as const)
              : doc.format === "epub"
                ? (["sections", "read", "bookview"] as const)
                : (["sections", "read"] as const)
            ).map((tab) => (
              <Button
                key={tab}
                variant="ghost"
                role="tab"
                aria-selected={leftTab === tab}
                onClick={() => {
                  if (leftTab !== tab) {
                    pushHistory()
                    setLeftTab(tab)
                  }
                }}
                className={cn(
                  TAB,
                  leftTab === tab ? "border-action text-ink-1" : "border-transparent text-ink-2 hover:text-ink-1",
                )}
              >
                {tab === "pdfview"
                  ? "PDF View"
                  : tab === "bookview"
                    ? "Book View"
                    : tab === "read"
                      ? "Read"
                      : "Sections"}
              </Button>
            ))}
            {/* Search — the only affordance for it was Cmd+F, which is
                undiscoverable and unreachable on a touch device. PDF View has
                its own search, so the button follows the tabs that use this one. */}
            {(leftTab === "sections" || leftTab === "read") && (
              <IconButton
                label="Search in document (⌘F)"
                aria-pressed={searchOpen}
                onClick={() => (searchOpen ? closeReaderSearch() : openReaderSearch())}
                className={cn(BAR_ICON, searchOpen && "text-ink-1")}
              >
                <Search />
              </IconButton>
            )}
            <PanelZoomResetButton panelId="reader" />
            {/* Highlight visibility toggle + dropdown */}
            <div className="relative flex items-center">
              <IconButton
                label={highlightsVisible ? "Hide highlights" : "Show highlights"}
                aria-pressed={highlightsVisible}
                onClick={() => setHighlightsVisible((v) => !v)}
                className={cn(BAR_ICON, "relative", highlightsVisible && "text-caution")}
              >
                <Highlighter />
                {(docAnnotations ?? []).length > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-action px-0.5 text-eyebrow font-bold tracking-normal text-action-fg">
                    {(docAnnotations ?? []).length}
                  </span>
                )}
              </IconButton>
              {(docAnnotations ?? []).length > 0 && (
                <IconButton
                  ref={highlightsToggleRef}
                  label="Manage highlights"
                  aria-expanded={highlightsPanelOpen}
                  onClick={() => setHighlightsPanelOpen((v) => !v)}
                  className="h-8 w-5 [&_svg]:size-2.5"
                >
                  <ChevronRight className={cn("transition-transform", highlightsPanelOpen && "rotate-90")} />
                </IconButton>
              )}
              {/* Highlights dropdown panel */}
              {highlightsPanelOpen && (docAnnotations ?? []).length > 0 && (
                <div
                  ref={highlightsPanelRef}
                  className="absolute right-0 top-full z-50 mt-1 max-h-64 w-72 overflow-auto rounded-lg border border-hairline bg-raised shadow-overlay"
                >
                  <div className="border-b border-hairline px-3 py-2">
                    <p className="text-caption font-medium text-ink-1">{(docAnnotations ?? []).length} highlight{(docAnnotations ?? []).length !== 1 ? "s" : ""}</p>
                  </div>
                  <ul className="divide-y divide-hairline">
                    {renderedHighlightItems}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* In-document search — shared by Sections and Read, which both key
              off data-section-id, so it stays put across a tab switch instead
              of living inside one tab's content. */}
          {searchOpen && (leftTab === "sections" || leftTab === "read") && (
            <div className="px-6 pt-3">
              <InDocSearchBar
                documentId={documentId}
                initialQuery={pendingSearchQuery}
                onConsumeInitialQuery={() => setPendingSearchQuery("")}
                onQueryChange={(query) => {
                  setSearchTerm(query)
                  setSearchMatchIndex(0)
                  setTotalSearchMatches(0)
                }}
                onResults={(results) => {
                  setSearchResults(orderHitsByDocument(results, sectionOrder))
                  setSearchHitIndex(0)
                  setSearchMatchIndex(0)
                }}
                onClose={() => {
                  closeReaderSearch()
                  setPendingSearchQuery("")
                }}
                hitIndex={searchHitIndex}
                totalHits={searchResults.length}
                matchIndex={searchMatchIndex}
                totalMatches={leftTab === "read" ? totalSearchMatches : undefined}
                onPrev={() => {
                  if (leftTab === "read" && totalSearchMatches > 0) {
                    setSearchMatchIndex((i) => (i - 1 + totalSearchMatches) % totalSearchMatches)
                  } else if (searchResults.length > 0) {
                    setSearchHitIndex((i) =>
                      (i - 1 + searchResults.length) % searchResults.length,
                    )
                  }
                }}
                onNext={() => {
                  if (leftTab === "read" && totalSearchMatches > 0) {
                    setSearchMatchIndex((i) => (i + 1) % totalSearchMatches)
                  } else if (searchResults.length > 0) {
                    setSearchHitIndex((i) => (i + 1) % searchResults.length)
                  }
                }}
              />
            </div>
          )}

          {/* PDF View — lazy-mounted, hidden when not active to preserve page state */}
          {doc.format === "pdf" && pdfViewVisited && (() => {
            let targetPdfPage = initialPage
            if (!targetPdfPage && readingPlace.pdf.openOn != null) targetPdfPage = readingPlace.pdf.openOn
            if (!targetPdfPage && initialSectionId) {
              const sec = doc.sections.find((s) => s.id === initialSectionId)
              if (sec && sec.page_start > 0) targetPdfPage = sec.page_start
            }
            return (
              <div data-zoom-panel="reader" className={cn("flex-1 overflow-hidden", leftTab !== "pdfview" && "hidden")}>
                <PDFViewer ref={pdfViewerRef} citationWords={citationWords} citationPage={citationPdfPage} documentId={documentId} sections={doc.sections} pageLabels={doc.page_labels ?? undefined} initialPage={targetPdfPage} initialSearch={initialSearch} annotations={docAnnotations ?? []} highlightsVisible={highlightsVisible} onPageChange={handlePageChange} onReadingPageChange={readingPlace.pdf.read} bookmarkPage={readingPlace.pdf.bookmark} onBookmarkChange={readingPlace.pdf.setBookmark} />
              </div>
            )
          })()}

          {/* Book View — lazy-mounted for EPUB documents */}
          {bookViewVisited && readingPlace.loaded && (
            <div data-zoom-panel="reader" className={cn("flex-1 overflow-hidden", leftTab !== "bookview" && "hidden")}>
              <EPUBViewer
                ref={epubViewerRef}
                documentId={documentId}
                initialPlace={readingPlace.epub.openOn}
                bookmark={readingPlace.epub.bookmark}
                onBookmarkChange={readingPlace.epub.setBookmark}
                onReadingPlaceChange={readingPlace.epub.read}
              />
            </div>
          )}

          {/* Read View — full document content as markdown, or transcript for YouTube.
              `data-reading-surface` marks this as the only pane whose sections count
              as reading: the contents list carries data-section-id too, and scrolling
              a table of contents is not reading the document. */}
          <div
            data-zoom-panel="reader"
            data-reading-surface=""
            className={cn("flex-1 overflow-hidden", leftTab !== "read" && "hidden")}
          >
            {isYouTube ? (
              <YouTubeTranscriptView
                doc={doc}
                initialSectionId={readTargetSectionId}
                citedChunkId={citedChunkId}
                citationTrigger={citationTrigger}
              />
            ) : (
              <ReadView
                documentId={documentId}
                initialSectionId={readTargetSectionId}
                annotations={docAnnotations ?? []}
                highlightsVisible={highlightsVisible}
                kind={doc.kind}
                form={doc.facets?.form}
                structureType={doc.structure_type}
                extractionReport={doc.extraction_report}
                enrichmentNotice={doc.enrichment_notice}
                sourceUrl={doc.source_url}
                searchTerm={searchOpen ? searchTerm : ""}
                citationWords={citationWords}
                citationTrigger={citationTrigger}
                searchHitSectionIds={searchHitSectionIds}
                searchMatchIndex={searchMatchIndex}
                onSearchMatchReport={handleSearchMatchReport}
                // The section the ACTIVE citation names, not the section the
                // reader happened to mount on. `initialSectionId` (this
                // component's own mount-time prop) is fixed for the reader's
                // whole lifetime, so a citation clicked in the docked chat
                // after the first one -- the common case, since the panel
                // stays open across a whole conversation -- always forced a
                // stale section to render eagerly while the REAL target sat
                // behind the visibility gate showing a skeleton, never
                // scrolled to and never marked. `readSectionId` is exactly
                // what `revealCitation` sets to `c.section_id` on every click.
                citedSectionId={readSectionId}
                onActiveSectionChange={onReadSection}
              />
            )}
          </div>

          {/* SelectionActionBar — fires on selections in both section list and PDF viewer */}
          <SelectionActionBar
            containerRef={readerContainerRef}
            resolveSourceRef={resolveSourceRef}
            onExplain={handleExplain}
            onAskInChat={selection.handleAskInChat}
            onHighlight={(text, sourceRef, color) => void selection.handleHighlight(text, sourceRef, color)}
              />

          {/* Section list */}
          <div
            ref={sectionListRef}
            className={cn(
              "relative flex-1 overflow-auto pb-6",
              (leftTab === "pdfview" || leftTab === "bookview" || leftTab === "read") && "hidden",
            )}
          >
            {leftTab === "sections" && (
              <>
                {/* Sticky "current section" banner — only shown when the user
                    has engaged with a section via any action. Lets them jump
                    back after the section list scrolls away from focus. */}
                {activeSectionId && sectionMap.has(activeSectionId) && (
                  <div className="sticky top-0 z-10 -mb-px border-b border-hairline bg-raised/95 px-4 py-1.5 backdrop-blur sm:px-6">
                    <div className="flex items-center gap-2">
                      <span className="lum-eyebrow shrink-0">Current</span>
                      <Button
                        variant="ghost"
                        onClick={() => scrollActiveSectionIntoView(activeSectionId)}
                        title="Jump to this section in the list"
                        className="h-7 min-w-0 flex-1 justify-start px-1.5 text-body font-medium text-ink-1"
                      >
                        <span className="truncate">{sectionMap.get(activeSectionId)?.heading || "(Untitled section)"}</span>
                      </Button>
                      <Button variant="ghost" onClick={() => setActiveSectionId(null)} title="Clear current section" className={TINY_LINK}>
                        Clear
                      </Button>
                    </div>
                  </div>
                )}
                {notesError && (
                  <p className="mb-2 px-4 pt-3 text-caption text-ink-2 sm:px-6">
                    Note indicators unavailable — could not load notes.
                  </p>
                )}
                <div className="px-4 pt-3 sm:px-6">
                  {doc.sections.length === 0 ? (
                    <p className="text-body text-ink-2">No sections detected.</p>
                  ) : (
                    <>
                      {sectionTree.childrenOf.size > 0 && (
                        <div className="mb-2 flex items-center justify-end gap-1 text-caption text-ink-2">
                          <Button variant="ghost" onClick={() => setCollapsedParents(new Set())} className={TINY_LINK}>
                            Expand all
                          </Button>
                          <span aria-hidden>·</span>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              const next = new Set<string>()
                              for (const s of doc.sections) {
                                if ((sectionTree.childrenOf.get(s.id)?.length ?? 0) > 0) next.add(s.id)
                              }
                              setCollapsedParents(next)
                            }}
                            className={TINY_LINK}
                          >
                            Collapse all
                          </Button>
                        </div>
                      )}
                      <ul className="space-y-3">
                        {renderedSectionItems}
                      </ul>
                    </>
                  )}
                  {doc.sections.length > listLimit && (
                    <div className="mt-6 flex justify-center pb-10">
                      <Button size="md" onClick={() => setListLimit((prev) => prev + 500)}>
                        <RefreshCw aria-hidden className={isLoading ? "animate-spin" : ""} />
                        Load next 500 sections
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="contents max-sm:hidden">
          <PanelResizer
            onPointerDown={insights.onPointerDown}
            dragging={insights.dragging}
            label="Resize insights panel"
          />
        </div>

        {insightsCollapsed && (
          <IconButton
            label="Show insights"
            onClick={toggleInsights}
            className="h-auto w-8 shrink-0 items-start rounded-none border-l border-hairline pt-4"
          >
            <PanelRightOpen />
          </IconButton>
        )}
        {/* Hidden rather than unmounted: collapsing the panel is a layout
            change, and it may not cost a streaming answer or an unsaved note
            draft. */}
        <div
          data-zoom-ignore=""
          // Full width below sm: the important flag beats the inline drag width.
          className={cn("flex shrink-0 flex-col overflow-hidden max-sm:!w-full", insightsCollapsed && "hidden")}
          ref={attachInsights}
          style={{ width: insights.width }}
        >
          <div className="flex items-center gap-1 border-b border-hairline px-3 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {panelTabs.map(({ id, label, Icon }) => (
              <Button
                key={id}
                variant="ghost"
                onClick={() => setInsightsTab(id)}
                aria-pressed={insightsTab === id}
                className={cn(
                  "h-7 gap-1.5 px-2 text-caption [&_svg]:size-3.5",
                  insightsTab === id && "bg-hover font-semibold text-ink-1",
                )}
              >
                <Icon aria-hidden />
                {label}
              </Button>
            ))}
            </div>
            <IconButton label="Hide insights" onClick={toggleInsights} className="ml-1 size-7">
              <PanelRightClose />
            </IconButton>
          </div>
          {/* Both stay mounted: a docked conversation that unmounted on every tab
              switch would drop a streaming answer. */}
          <div className={`min-h-0 flex-1 overflow-hidden ${insightsTab === "ask" ? "" : "hidden"}`}>
            <ChatConversation
              variant="docked"
              threadKey={docThreadKey(documentId)}
              pinnedDocumentId={documentId}
              onCitationInDocument={revealCitation}
              readingSection={readingSectionNow}
            />
          </div>
          <div className={`min-h-0 flex-1 overflow-hidden ${insightsTab === "note" ? "" : "hidden"}`}>
            {noteCaptureOpen ? (
              <NoteComposer
                // Each opened note gets a fresh composer; a capture keeps one so later
                // selections append to it.
                key={openNoteId ?? "capture"}
                variant="docked"
                open
                captureKey={noteCaptureKey}
                noteId={openNoteId}
                onClose={closeNoteCapture}
                noteNav={{
                  ids: (docNotes ?? []).map((n) => n.id),
                  onNavigate: (id) => {
                    setOpenNoteEditor(null)
                    setDocNoteOpen(false)
                    setOpenNoteId(id)
                  },
                }}
                onSaved={() => {
                  void qc.invalidateQueries({ queryKey: ["notes-for-doc", documentId] })
                  void qc.invalidateQueries({ queryKey: ["notes"] })
                  void qc.invalidateQueries({ queryKey: ["notes-groups"] })
                }}
                initialSourceDocIds={[documentId]}
                lockedCollectionId={autoCollection?.id ?? null}
                documentId={documentId}
                // Where the note came from, structured rather than only quoted
                // in its text: the section whose note button was pressed.
                // Without it a note stored no section at all and nothing could
                // resolve it back.
                sectionId={openNoteEditor}
              />
            ) : (
              <div className="flex h-full min-h-0 flex-col overflow-auto p-4">
                <Button
                  onClick={() => {
                    tabBefore.current = "note"
                    setDocNoteOpen(true)
                  }}
                  className="mb-3 w-fit gap-1.5 px-3 [&_svg]:size-3.5"
                >
                  <StickyNote aria-hidden />
                  New note
                </Button>
                {notesLoading ? (
                  <div className="space-y-2">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <div key={i} className="h-12 animate-pulse rounded-md bg-sunken" />
                    ))}
                  </div>
                ) : notesError ? (
                  <p role="alert" className="text-caption text-negative-fg">Could not load notes for this document.</p>
                ) : (docNotes?.length ?? 0) === 0 ? (
                  <p className="text-caption text-ink-2">
                    No notes on this document yet. Start one above.
                  </p>
                ) : (
                  <ul data-testid="docked-notes-list" className="space-y-2">
                    {docNotes?.map((n) => (
                      <li key={n.id} className="rounded-lg border border-hairline transition-colors hover:border-line-strong">
                        <div className="group flex items-center">
                          <Button
                            variant="ghost"
                            // A note opened from a document is edited beside it.
                            onClick={() => {
                              tabBefore.current = "note"
                              setOpenNoteId(n.id)
                            }}
                            className={cn(ROW_BUTTON, "rounded-none rounded-tl-lg py-2")}
                          >
                            <span className="truncate text-caption text-ink-1">
                              {n.title?.trim() || stripMarkdown(n.content).slice(0, 90) || "Untitled note"}
                            </span>
                          </Button>
                          {confirmingNoteId === n.id ? (
                            <span className="flex shrink-0 items-center gap-1 pr-2">
                              <Button onClick={() => setConfirmingNoteId(null)} className={TINY_ACTION}>
                                Keep
                              </Button>
                              <Button variant="danger" onClick={() => void handleDeleteNote(n.id)} className={TINY_ACTION}>
                                Delete note
                              </Button>
                            </span>
                          ) : (
                            <IconButton
                              label="Delete this note"
                              onClick={() => setConfirmingNoteId(n.id)}
                              className="mr-1 size-6 shrink-0 opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3"
                            >
                              <Trash2 />
                            </IconButton>
                          )}
                        </div>
                        {n.section_id && (
                          <Button
                            variant="ghost"
                            onClick={() => goToSection(n.section_id!)}
                            className={cn(ROW_BUTTON, "w-full rounded-none rounded-b-lg border-t border-hairline py-1 text-eyebrow tracking-normal")}
                          >
                            <span className="truncate">Go to {sectionMap.get(n.section_id)?.heading ?? "the passage"}</span>
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          {/* Practice: this document's flashcards, and the Feynman session that
              takes the face over while one is running. */}
          <div className={`min-h-0 flex-1 overflow-hidden ${insightsTab === "practice" ? "" : "hidden"}`}>
            {feynmanSection && FeynmanPanel ? (
              <Suspense fallback={null}>
                <FeynmanPanel
                  documentId={documentId}
                  sectionId={feynmanSection}
                  concept={doc.sections.find((s) => s.id === feynmanSection)?.heading ?? ""}
                  onClose={closeFeynman}
                />
              </Suspense>
            ) : practiceChapter ? (
              <ChapterPracticePanel
                key={practiceChapter.id}
                documentId={documentId}
                chapter={practiceChapter}
                onJumpToSource={revealChapterCardSource}
                onClose={closeChapterPractice}
              />
            ) : (
              <PracticePanel
                documentId={documentId}
                // A section chosen on its own scopes it; without one it is the
                // whole document.
                sectionId={practiceSection?.id}
                sectionHeading={practiceSection?.heading}
                context=""
                onClearScope={() => setPracticeSection(null)}
                onJumpToSource={revealCardSource}
                onPracticeChapter={openChapterPractice}
              />
            )}
          </div>
          <div className={`min-h-0 flex-1 overflow-hidden ${insightsTab === "explain" ? "" : "hidden"}`}>
            {explainText ? (
              <ExplanationPanel
                // A new passage is a new explanation, not a reset of this one.
                key={`${explainMode}:${explainText}`}
                text={explainText}
                documentId={documentId}
                mode={explainMode}
                onClose={closeExplain}
              />
            ) : (
              <div className="p-4">
                <p className="text-xs text-muted-foreground">
                  Select a term and choose Define, or a passage and choose Simplify. The answer
                  streams here, beside the text it is about.
                </p>
              </div>
            )}
          </div>
          <div className={`min-h-0 flex-1 overflow-auto p-6 ${insightsTab === "insights" ? "" : "hidden"}`}>
          {/* Video player for video documents */}
          {isVideo && videoUrl && (
            <VideoPlayer videoRef={videoRef} videoUrl={videoUrl} />
          )}
          {/* Chapter Goals panel — only visible for tech_book/tech_article with extracted objectives */}
          <ChapterGoalsPanel
            documentId={documentId}
            sectionId={activeSectionGoals}
            onStudyClick={handleStudyClick}
          />
          <SummaryPanel
            documentId={documentId}
            form={doc.facets?.form}
          />
          </div>
        </div>

      </div>

      {/* Audio mini-player — sticky bottom bar, audio documents only */}
      {isAudio && audioUrl && (
        <AudioMiniPlayer
          audioRef={audioRef}
          audioUrl={audioUrl}
          playing={audioPlaying}
          currentTime={audioCurrentTime}
          duration={audioDuration}
          onPlayPause={handleAudioPlayPause}
          onSeek={handleAudioSeek}
          onTimeUpdate={() => {
            if (audioRef.current) setAudioCurrentTime(audioRef.current.currentTime)
          }}
          onLoadedMetadata={() => {
            if (audioRef.current) setAudioDuration(audioRef.current.duration)
          }}
          onEnded={() => setAudioPlaying(false)}
        />
      )}

    </div>
  )
}
