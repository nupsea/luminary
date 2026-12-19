/**
 * /notes/:noteId -- full-page note editor, also served at /notes/new for a note that
 * does not exist yet. Deep-linkable home for notes: live CM6 editor, reading view,
 * properties rail, backlinks, and an outline rail for structured notes (3+ headings).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import {
  ArrowLeft,
  BookOpen,
  Check,
  Columns2,
  Download,
  FileText,
  Keyboard,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  PanelRight,
  PencilLine,
  Star,
  Tag,
  Trash2,
  Wand2,
} from "lucide-react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { MarkdownRenderer, type ImageSize } from "@/components/MarkdownRenderer"
import { usePanelZoomStore } from "@/store/panelZoomStore"
import { PanelZoomResetButton } from "@/components/PanelZoomResetButton"
import { NoteConceptChips } from "@/components/NoteConceptChips"
import { TagAutocomplete } from "@/components/TagAutocomplete"
import { type MarkdownEditorHandle } from "@/components/notes/MarkdownCodeEditor"
import { NoteBacklinks } from "@/components/notes/NoteBacklinks"
import { NoteCollectionsField } from "@/components/notes/NoteCollectionsField"
import { NoteEditor } from "@/components/notes/NoteEditor"
import { NoteShortcutsDialog } from "@/components/notes/NoteShortcutsDialog"
import { NotePdfExport } from "@/components/notes/NotePdfExport"
import { NoteSourceDocsField } from "@/components/notes/NoteSourceDocsField"
import { VoiceRecordButton } from "@/components/VoiceRecordButton"
import { setImageSizeInMarkdown } from "@/components/notes/markdownEditorCommands"
import { type NoteLinkCompletionConfig } from "@/components/notes/noteLinkCompletion"
import { Skeleton } from "@/components/ui/skeleton"
import { Button, IconButton } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { EmptyState } from "@/components/ui/empty-state"
import { cn } from "@/lib/utils"

const TOOL = "size-7 [&_svg]:size-3.5"
const HEADER_ICON = "size-7 [&_svg]:size-3.5"
const MENU_ITEM = "h-7 w-full justify-start px-3 text-caption font-normal"
const RAIL_HEADING = "flex items-center gap-2 text-ink-2"
import { apiBaseUrl, apiGet } from "@/lib/apiClient"
import { flattenCollectionTree } from "@/lib/collectionUtils"
import {
  EMPTY_DRAFT,
  NEW_NOTE_KEY,
  NEW_NOTE_ROUTE_ID,
  useNoteAutosave,
  type NoteDraft,
} from "@/lib/noteAutosave"
import { downloadNoteMarkdown } from "@/lib/noteExport"
import { appendCapture } from "@/lib/noteCapture"
import { useNoteSaveShortcut } from "@/lib/noteEditorUtils"
import { getModifierLabel } from "@/lib/keyboard"
import { dispatchTagNavigate } from "@/lib/noteNavigateUtils"
import {
  addNoteToCollection,
  createNoteLink,
  deleteNote,
  fetchCollectionTree,
  fetchNoteAutocomplete,
  fetchSuggestedTags,
  getNote,
  removeNoteFromCollection,
  toggleNoteFavorite,
} from "@/lib/notesApi"
import { useBackNavigation } from "@/hooks/useBackNavigation"
import { useNoteEditorUi } from "@/store/noteEditorUi"

interface DocumentItem {
  id: string
  title: string
}

interface OutlineItem {
  level: number
  text: string
  line: number
  headingIndex: number
}

function parseOutline(content: string): OutlineItem[] {
  const items: OutlineItem[] = []
  let inFence = false
  content.split("\n").forEach((raw, line) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence
    if (inFence) return
    const m = raw.match(/^(#{1,3})\s+(.+)$/)
    if (m) {
      items.push({
        level: m[1].length,
        text: m[2].replace(/[`*_[\]]/g, "").trim(),
        line,
        headingIndex: items.length,
      })
    }
  })
  return items
}

export default function NotePage() {
  const { noteId } = useParams<{ noteId: string }>()
  // /notes/new renders the same editor with nothing loaded; the autosaver creates the
  // note on first content, exactly as the quick composer does, and the URL is swapped
  // for the real id once it exists.
  const isNew = noteId === NEW_NOTE_ROUTE_ID
  const navigate = useNavigate()
  const { canGoBack, backLabel, goBack, fromPath } = useBackNavigation()
  const qc = useQueryClient()

  const [readingView, setReadingView] = useState(false)
  const [editContent, setEditContent] = useState("")
  const [editTags, setEditTags] = useState<string[]>([])
  const [editTitle, setEditTitle] = useState("")
  const [checkedCollectionIds, setCheckedCollectionIds] = useState<Set<string>>(new Set())
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [pdfExporting, setPdfExporting] = useState(false)
  const [suggestedTags, setSuggestedTags] = useState<string[]>([])
  const [isFetchingTags, setIsFetchingTags] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const editorHandleRef = useRef<MarkdownEditorHandle | null>(null)
  const proseRef = useRef<HTMLDivElement>(null)
  // The write pane is a CodeMirror view keyed on layout shape (editor-only vs.
  // split), so toggling split preview unmounts and remounts it -- silently
  // resetting scroll to the top of the note. Captured on click, before the
  // remount, and reapplied once the new instance is mounted below.
  const pendingScrollLineRef = useRef<number | null>(null)
  const editContentRef = useRef(editContent)
  editContentRef.current = editContent

  const handleSetImageSize = useCallback((src: string, size: ImageSize) => {
    setEditContent(setImageSizeInMarkdown(editContentRef.current, src, size, apiBaseUrl()))
  }, [])

  const propsRailOpen = useNoteEditorUi((s) => s.propsRailOpen)
  const setPropsRailOpen = useNoteEditorUi((s) => s.setPropsRailOpen)
  const splitPreview = useNoteEditorUi((s) => s.splitPreview)
  const setSplitPreview = useNoteEditorUi((s) => s.setSplitPreview)

  const {
    data: note,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["note", noteId],
    queryFn: () => getNote(noteId!),
    enabled: Boolean(noteId) && !isNew,
    retry: false,
    staleTime: 10_000,
  })

  const notePreviewZoom = usePanelZoomStore((s) => s.getZoom("note-preview"))

  const { data: documents = [] } = useQuery({
    queryKey: ["notes-documents"],
    queryFn: async () => {
      const data = await apiGet<{ items?: DocumentItem[] } | DocumentItem[]>("/documents", {
        page_size: "100",
      }).catch(() => [] as DocumentItem[])
      return Array.isArray(data) ? data : (data.items ?? [])
    },
    staleTime: 60_000,
  })

  const { data: collectionTree, isLoading: collectionsLoading } = useQuery({
    queryKey: ["collections-tree"],
    queryFn: () => fetchCollectionTree(),
    staleTime: 30_000,
  })
  const allCollections = collectionTree ? flattenCollectionTree(collectionTree) : []

  useEffect(() => {
    if (!note) return
    setEditContent(note.content)
    setEditTags(note.tags ?? [])
    setEditTitle(note.title ?? "")
    setCheckedCollectionIds(new Set((note.collections ?? []).map((c) => c.id)))
    setSelectedDocIds(
      note.source_document_ids?.length > 0
        ? note.source_document_ids
        : note.document_id
          ? [note.document_id]
          : [],
    )
    setReadingView(false)
    setConfirmDelete(false)
    setSuggestedTags([])
    setIsFetchingTags(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.id])

  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const modLabel = getModifierLabel()

  // Cmd+F in reading view opens find in the editor once it has mounted (#635).
  const pendingFindRef = useRef(false)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "e") {
        e.preventDefault()
        setReadingView((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "/" || e.code === "Slash")) {
        e.preventDefault()
        setShortcutsOpen((v) => !v)
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === "f" && !e.defaultPrevented) {
        // The desktop webview has no find of its own; with the editor focused, CM took it.
        e.preventDefault()
        if (editorHandleRef.current) {
          editorHandleRef.current.openFind()
        } else {
          pendingFindRef.current = true
          setReadingView(false)
        }
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  useEffect(() => {
    if (readingView || !pendingFindRef.current) return
    // Next frame, cancelled on cleanup: a remount (StrictMode) must not spend the flag on a dead view.
    const frame = requestAnimationFrame(() => {
      pendingFindRef.current = false
      editorHandleRef.current?.openFind()
    })
    return () => cancelAnimationFrame(frame)
  }, [readingView])

  // Runs after the write pane's remount above has committed and attached its
  // handle, restoring the scroll position the split-preview toggle captured.
  // topSourceLine() answers 1-based (matching CodeMirror's own Line.number);
  // scrollToLine takes the 0-based index parseOutline also hands it.
  useEffect(() => {
    const line = pendingScrollLineRef.current
    if (line == null) return
    pendingScrollLineRef.current = null
    editorHandleRef.current?.scrollToLine(Math.max(0, Math.floor(line) - 1))
  }, [splitPreview])

  // Refresh list surfaces once on leave; per-keystroke invalidation would
  // refetch the whole notes list for every autosave.
  useEffect(() => {
    return () => {
      void qc.invalidateQueries({ queryKey: ["notes"], refetchType: "none" })
      void qc.invalidateQueries({ queryKey: ["notes-for-doc"], refetchType: "none" })
      void qc.invalidateQueries({ queryKey: ["notes-groups"], refetchType: "none" })
    }
  }, [qc])

  const autosaveBaseline: NoteDraft = note
    ? {
        content: note.content,
        title: note.title ?? "",
        tags: note.tags ?? [],
        sourceDocIds:
          note.source_document_ids?.length > 0
            ? note.source_document_ids
            : note.document_id
              ? [note.document_id]
              : [],
      }
    : EMPTY_DRAFT

  const { status: saveStatus, flush } = useNoteAutosave({
    bindKey: isNew ? NEW_NOTE_KEY : (note?.id ?? null),
    baseline: autosaveBaseline,
    draft: { content: editContent, title: editTitle, tags: editTags, sourceDocIds: selectedDocIds },
    enabled: isNew || Boolean(note),
    onSaved: (saved) => {
      qc.setQueryData(["note", saved.id], saved)
      void qc.invalidateQueries({ queryKey: ["notes"] })
      if (isNew) {
        // Swap /notes/new for the real id without adding a history entry, so Back still
        // returns to the list rather than to an empty editor.
        navigate(`/notes/${saved.id}`, { replace: true, state: { from: "/notes" } })
      }
    },
  })

  useNoteSaveShortcut(() => void flush().catch(() => {}), Boolean(note))

  const favoriteMut = useMutation({
    mutationFn: (fav: boolean) => toggleNoteFavorite(noteId!, fav),
    onSuccess: (updated) => {
      qc.setQueryData(["note", noteId], updated)
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      toast.success(updated.is_favorite ? "Added to favorites" : "Removed from favorites")
    },
    onError: () => {
      toast.error("Failed to update favorite")
    },
  })

  async function handleFetchSuggestions() {
    if (!note) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setIsFetchingTags(true)
    try {
      const suggestions = await fetchSuggestedTags(note.id, controller.signal)
      if (controller.signal.aborted) return
      setSuggestedTags(suggestions.filter((t) => !editTags.includes(t)))
    } finally {
      if (!controller.signal.aborted) setIsFetchingTags(false)
    }
  }

  function handleCollectionToggle(collectionId: string, checked: boolean) {
    if (!note) return
    if (checked) {
      void addNoteToCollection(collectionId, note.id).then(() => {
        setCheckedCollectionIds((prev) => new Set([...prev, collectionId]))
        void qc.invalidateQueries({ queryKey: ["notes"] })
      })
    } else {
      void removeNoteFromCollection(collectionId, note.id).then(() => {
        setCheckedCollectionIds((prev) => {
          const next = new Set(prev)
          next.delete(collectionId)
          return next
        })
        void qc.invalidateQueries({ queryKey: ["notes"] })
      })
    }
  }

  async function handleOpenLinkedNote(targetId: string) {
    // Prefetch target note query so navigation renders instantly with zero loading delay
    void qc.prefetchQuery({ queryKey: ["note", targetId], queryFn: () => getNote(targetId) })
    if (saveStatus === "saving" || saveStatus === "error") {
      try {
        await flush()
      } catch {
        toast.error("Could not save note before navigating")
        return
      }
    }
    navigate(`/notes/${targetId}`, { state: { from: note?.id ? `/notes/${note.id}` : "/notes" } })
  }

  const linkCompletion = useMemo<NoteLinkCompletionConfig>(
    () => ({
      fetchCandidates: fetchNoteAutocomplete,
      excludeId: () => note?.id ?? null,
      onPick: (targetId) => {
        if (!note || note.id === targetId) return
        void createNoteLink(note.id, targetId, "see-also")
          .then(() => {
            void qc.invalidateQueries({ queryKey: ["note-links", note.id] })
          })
          .catch(() => {})
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [note?.id],
  )

  async function handleExportMarkdown() {
    setExportMenuOpen(false)
    if (!note) return
    try {
      await flush()
    } catch {
      toast.error("Could not save note before exporting")
      return
    }
    await downloadNoteMarkdown(note.id)
  }

  const deleteMut = useMutation({
    mutationFn: () => deleteNote(note!.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      navigate("/notes")
    },
  })

  const outline = useMemo(() => parseOutline(editContent), [editContent])
  const showOutline = outline.length >= 3

  function handleOutlineClick(item: OutlineItem) {
    if (readingView) {
      const headings = proseRef.current?.querySelectorAll("h1, h2, h3")
      headings?.[item.headingIndex]?.scrollIntoView({ behavior: "smooth", block: "start" })
    } else {
      editorHandleRef.current?.scrollToLine(item.line)
    }
  }

  if (isLoading && !isNew) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4 p-8">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    )
  }

  if (!isNew && (isError || !note)) {
    return (
      <EmptyState
        icon={FileText}
        title="Note not found"
        hint="It may have been deleted, or the link is stale."
        className="py-24"
        action={
          <div className="flex items-center gap-2">
            <Button onClick={() => void refetch()}>Retry</Button>
            <Button variant="primary" onClick={() => navigate("/notes")}>Back to Notes</Button>
          </div>
        }
      />
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header: back, view toggles, title, status, delete */}
      <div className="shrink-0 border-b border-hairline px-4 pb-3 pt-3 sm:px-6 sm:pt-4">
        <div className="mb-2 flex flex-wrap items-center gap-1 sm:gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              if (fromPath === "/notes" || !canGoBack) {
                navigate("/notes")
              } else if (fromPath?.includes("?")) {
                navigate(fromPath)
              } else {
                goBack()
              }
            }}
            className="h-7 gap-1.5 px-2 text-caption [&_svg]:size-3"
          >
            <ArrowLeft aria-hidden />
            {canGoBack ? backLabel : "Back to Notes"}
          </Button>
          <div className="flex items-center sm:ml-2">
            <IconButton
              label={readingView ? `Back to editor (${modLabel}+E)` : `Reading view (${modLabel}+E)`}
              aria-pressed={readingView}
              onClick={() => setReadingView((v) => !v)}
              className={cn(TOOL, readingView && "text-ink-1")}
            >
              {readingView ? <PencilLine /> : <BookOpen />}
            </IconButton>
            {!readingView && (
              // Split preview and the properties rail need width a phone does not have.
              <span className="hidden items-center sm:flex">
                <IconButton
                  label={splitPreview ? "Hide preview pane" : "Show preview pane"}
                  aria-pressed={splitPreview}
                  onClick={() => {
                    pendingScrollLineRef.current = editorHandleRef.current?.topSourceLine() ?? null
                    setSplitPreview(!splitPreview)
                  }}
                  className={cn(TOOL, splitPreview && "text-ink-1")}
                >
                  <Columns2 />
                </IconButton>
                <IconButton
                  label={propsRailOpen ? "Hide properties" : "Show properties"}
                  aria-pressed={propsRailOpen}
                  onClick={() => setPropsRailOpen(!propsRailOpen)}
                  className={cn(TOOL, propsRailOpen && "text-ink-1")}
                >
                  <PanelRight />
                </IconButton>
              </span>
            )}
            <VoiceRecordButton
              size="sm"
              variant="icon"
              onTranscribed={(text) => {
                if (!editorHandleRef.current?.insertDictation(text)) {
                  setEditContent((prev) => appendCapture(prev, text))
                }
                toast.success("Dictation added to note")
              }}
              title="Dictate into note (Whisper)"
            />
            {!readingView && (
              <IconButton
                label={`Link to note (${modLabel}+K)`}
                onClick={() => {
                  editorHandleRef.current?.insertBlock("[[")
                }}
                className={TOOL}
              >
                <Link2 />
              </IconButton>
            )}
            <PanelZoomResetButton panelId={readingView ? "note-preview" : "note-editor"} />
            <IconButton
              label={`Keyboard shortcuts (${modLabel}+/)`}
              onClick={() => setShortcutsOpen(true)}
              className={cn(TOOL, "max-sm:hidden")}
            >
              <Keyboard />
            </IconButton>
          </div>
          <div
            role="status"
            className="ml-auto flex items-center gap-2 text-caption text-ink-2 [&_svg]:size-3"
          >
            {saveStatus === "saving" ? (
              <>
                <Loader2 aria-hidden className="animate-spin" />
                Saving...
              </>
            ) : saveStatus === "saved" ? (
              <>
                <Check aria-hidden className="text-positive" />
                Saved
              </>
            ) : saveStatus === "error" ? (
              <>
                <span className="font-medium text-negative-fg">Save failed</span>
                <Button onClick={() => void flush().catch(() => {})} className="h-6 px-2 text-caption">
                  Retry
                </Button>
              </>
            ) : (
              <span className="max-sm:hidden">Autosaves as you type</span>
            )}
          </div>
          {note && (
            <IconButton
              label={note.is_favorite ? "Remove from favorites" : "Add to favorites"}
              variant="secondary"
              aria-pressed={Boolean(note.is_favorite)}
              onClick={() => favoriteMut.mutate(!note.is_favorite)}
              className={cn(HEADER_ICON, note.is_favorite ? "text-caution" : "text-ink-2 hover:text-caution")}
            >
              <Star className={cn(note.is_favorite && "fill-current")} />
            </IconButton>
          )}
          {note && (
          <div className="relative">
            <IconButton
              label="Export note"
              variant="secondary"
              aria-expanded={exportMenuOpen}
              onClick={() => setExportMenuOpen((v) => !v)}
              disabled={pdfExporting}
              className={HEADER_ICON}
            >
              {pdfExporting ? <Loader2 className="animate-spin" /> : <Download />}
            </IconButton>
            {exportMenuOpen && (
              <div
                className="absolute right-0 top-full z-50 mt-0.5 flex min-w-40 flex-col rounded-lg border border-hairline bg-raised p-1 shadow-overlay"
                onMouseLeave={() => setExportMenuOpen(false)}
              >
                <Button variant="ghost" className={MENU_ITEM} onClick={() => void handleExportMarkdown()}>
                  Markdown (.md)
                </Button>
                <Button
                  variant="ghost"
                  className={MENU_ITEM}
                  onClick={() => {
                    setExportMenuOpen(false)
                    setPdfExporting(true)
                  }}
                >
                  PDF (print)
                </Button>
              </div>
            )}
          </div>
          )}
          {note && (confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="text-caption text-ink-2">Delete note forever?</span>
              <Button variant="danger" onClick={() => deleteMut.mutate()} disabled={deleteMut.isPending} className="h-7 px-2.5 text-caption">
                Confirm
              </Button>
              <Button onClick={() => setConfirmDelete(false)} className="h-7 px-2.5 text-caption">
                Cancel
              </Button>
            </div>
          ) : (
            <IconButton
              label="Delete note"
              variant="secondary"
              onClick={() => setConfirmDelete(true)}
              className={cn(HEADER_ICON, "text-ink-2 hover:border-danger/40 hover:text-danger")}
            >
              <Trash2 />
            </IconButton>
          ))}
        </div>
        <input
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          placeholder="Untitled note"
          aria-label="Note title"
          readOnly={readingView}
          className="w-full bg-transparent text-h2 font-semibold leading-tight text-ink-1 placeholder:font-normal placeholder:text-ink-3 focus:outline-none sm:text-h1"
        />
      </div>

      <div className="flex min-h-0 flex-1">
        {showOutline && (
          <nav aria-label="Outline" className="hidden w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-hairline px-3 py-4 lg:flex">
            <div className={cn(RAIL_HEADING, "mb-1 px-2")}>
              <List aria-hidden size={12} />
              <span className="lum-eyebrow">Outline</span>
            </div>
            {outline.map((item) => (
              <Button
                key={`${item.line}-${item.text}`}
                variant="ghost"
                onClick={() => handleOutlineClick(item)}
                className="h-auto justify-start px-2 py-1 text-left text-caption font-normal"
                style={{ paddingLeft: `${8 + (item.level - 1) * 12}px` }}
                title={item.text}
              >
                <span className="truncate">{item.text}</span>
              </Button>
            ))}
          </nav>
        )}

        {readingView ? (
          <div
            data-zoom-panel="note-preview"
            style={{ fontSize: `${notePreviewZoom * 0.875}rem` }}
            className="flex-1 overflow-auto"
          >
            <div ref={proseRef} className="mx-auto max-w-3xl px-4 py-6 sm:px-8">
              {editContent.trim() ? (
                <MarkdownRenderer
                  reading
                  bracketMath={false}
                  onNoteLinkClick={(id) => void handleOpenLinkedNote(id)}
                  onSetImageSize={handleSetImageSize}
                >
                  {editContent}
                </MarkdownRenderer>
              ) : (
                <p className="text-body italic text-ink-2">Start writing...</p>
              )}
              <div className="mt-12 space-y-6 border-t border-hairline pb-12 pt-6">
                <div className="flex flex-col gap-2">
                  <div className={RAIL_HEADING}>
                    <Tag aria-hidden size={12} />
                    <span className="lum-eyebrow">Tags</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {editTags.length ? (
                      editTags.map((t) => {
                        const parts = t.split("/")
                        return (
                          <Button
                            key={t}
                            variant="ghost"
                            onClick={() => {
                              navigate("/notes")
                              dispatchTagNavigate(t)
                            }}
                            className="h-6 gap-0 rounded-full bg-sunken px-2 text-caption font-normal"
                          >
                            <span className="text-ink-1">{parts[0]}</span>
                            {parts.length > 1 && (
                              <span className="text-ink-2">
                                {"/" + parts.slice(1).join("/")}
                              </span>
                            )}
                          </Button>
                        )
                      })
                    ) : (
                      <span className="text-caption italic text-ink-2">No tags</span>
                    )}
                  </div>
                </div>
                {note && (
                  <>
                    <NoteConceptChips noteId={note.id} noteTitle={note.title ?? undefined} />
                    <NoteBacklinks
                      noteId={note.id}
                      onOpenNote={(id) => void handleOpenLinkedNote(id)}
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-4 sm:px-6">
              <NoteEditor
                layout={splitPreview ? "splitter" : "editor"}
                content={editContent}
                onContentChange={setEditContent}
                linkCompletion={linkCompletion}
                editorRef={editorHandleRef}
                onOpenShortcuts={() => setShortcutsOpen(true)}
                onNoteLinkClick={(id) => void handleOpenLinkedNote(id)}
              />
              {note && (
                <NoteBacklinks
                  noteId={note.id}
                  onOpenNote={(id) => void handleOpenLinkedNote(id)}
                />
              )}
            </div>

            {propsRailOpen && (
              <aside aria-label="Note properties" className="hidden w-80 shrink-0 flex-col gap-5 overflow-hidden border-l border-hairline px-4 py-5 sm:flex">
                <div className="flex max-h-[30%] shrink-0 flex-col gap-2 overflow-y-auto">
                  <div className="flex items-center justify-between">
                    <div className={RAIL_HEADING}>
                      <Tag aria-hidden size={12} />
                      <span className="lum-eyebrow">Tags</span>
                    </div>
                    <Button
                      variant="ghost"
                      onClick={() => void handleFetchSuggestions()}
                      disabled={isFetchingTags}
                      className="h-6 gap-1 px-1.5 text-caption [&_svg]:size-3"
                    >
                      {isFetchingTags ? <Loader2 aria-hidden className="animate-spin" /> : <Wand2 aria-hidden />}
                      Suggest tags
                    </Button>
                  </div>
                  <TagAutocomplete tags={editTags} onChange={setEditTags} />
                  {suggestedTags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-caption font-medium text-ink-2">Suggestions:</span>
                      {suggestedTags.map((tag) => (
                        <Chip
                          key={tag}
                          onClick={() => {
                            setEditTags((prev) => [...new Set([...prev, tag])])
                            setSuggestedTags((prev) => prev.filter((t) => t !== tag))
                          }}
                          tip="Add this tag"
                          className="h-6 border-dashed px-2 text-caption [&_svg]:size-2.5"
                        >
                          <Check aria-hidden />
                          {tag}
                        </Chip>
                      ))}
                      <Button variant="ghost" onClick={() => setSuggestedTags([])} className="h-6 px-1.5 text-caption font-normal">
                        Dismiss
                      </Button>
                    </div>
                  )}
                </div>

                {note && (
                  <div className="shrink-0">
                    <NoteConceptChips noteId={note.id} noteTitle={note.title ?? undefined} />
                  </div>
                )}

                <div className="flex min-h-0 flex-1 flex-col gap-2">
                  <div className={cn(RAIL_HEADING, "shrink-0")}>
                    <LayoutGrid aria-hidden size={12} />
                    <span className="lum-eyebrow">Collections</span>
                  </div>
                  <NoteCollectionsField
                    collections={allCollections}
                    checkedIds={checkedCollectionIds}
                    onToggle={handleCollectionToggle}
                    loading={collectionsLoading}
                    className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
                  />
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-2">
                  <div className={cn(RAIL_HEADING, "shrink-0")}>
                    <FileText aria-hidden size={12} />
                    <span className="lum-eyebrow">Source Documents</span>
                  </div>
                  <NoteSourceDocsField
                    documents={documents}
                    selectedIds={selectedDocIds}
                    onChange={setSelectedDocIds}
                    emptyMessage="No source documents available"
                    className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
                  />
                </div>
              </aside>
            )}
          </>
        )}
      </div>
      {pdfExporting && (
        <NotePdfExport
          title={editTitle.trim() || note?.title || ""}
          content={editContent}
          onDone={() => setPdfExporting(false)}
        />
      )}
      <NoteShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </div>
  )
}
