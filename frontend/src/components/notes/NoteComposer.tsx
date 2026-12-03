/**
 * NoteComposer -- capture surface for new notes. Title optional, autosaving
 * body, append-to-existing command, and an "open full note" escape hatch into
 * /notes/:id. Metadata beyond tags lives on the full page.
 *
 * Two variants of the same composer: `sheet` slides over the page it was
 * opened from, `docked` sits in a panel beside a document the reader is still
 * working in.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ExternalLink, Keyboard, Loader2, Search, X } from "lucide-react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { type MarkdownEditorHandle } from "@/components/notes/MarkdownCodeEditor"
import { NoteEditor } from "@/components/notes/NoteEditor"
import { NoteShortcuts } from "@/components/notes/NoteShortcuts"
import { type NoteLinkCompletionConfig } from "@/components/notes/noteLinkCompletion"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { VoiceRecordButton } from "@/components/VoiceRecordButton"
import { Button, IconButton } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { cn } from "@/lib/utils"
import { apiGet } from "@/lib/apiClient"
import { appendCapture } from "@/lib/noteCapture"
import {
  EMPTY_DRAFT,
  NEW_NOTE_KEY,
  resolveFinalizedNote,
  useNoteAutosave,
  type NoteDraft,
} from "@/lib/noteAutosave"
import { getModifierLabel } from "@/lib/keyboard"
import { useNoteSaveShortcut } from "@/lib/noteEditorUtils"
import {
  addNoteToCollection,
  createNoteLink,
  deleteNote,
  fetchNoteAutocomplete,
  patchNote,
  type Note,
} from "@/lib/notesApi"

interface ExistingNoteSummary {
  id: string
  content: string
  tags: string[]
  updated_at: string
}

function firstLine(content: string): string {
  const line = content.split("\n").find((l) => l.trim().length > 0) ?? ""
  return line.length > 80 ? line.slice(0, 80) + "..." : line
}

export interface NoteComposerProps {
  open: boolean
  onClose: () => void
  onSaved: (note: Note) => void
  initialContent?: string
  initialCollectionId?: string
  initialSourceDocIds?: string[]
  lockedCollectionId?: string | null
  /** Reader section capture: stamped onto the created note. */
  documentId?: string
  sectionId?: string | null
  /** The chunk the note was taken from, where the view had one. */
  chunkId?: string | null
  /**
   * Open an existing note for editing rather than starting a new one. The note
   * a reader opens in the panel is edited there, not on another page.
   */
  noteId?: string | null
  variant?: "sheet" | "docked"
  /**
   * Identifies the capture `initialContent` carries. A docked composer outlives
   * the capture that opened it, so a later one appends rather than being lost.
   */
  captureKey?: string | null
  /**
   * The document's notes, in list order, and where leaving this one goes: an id opens
   * that note, null returns to the list. Both save first, as Done does.
   */
  noteNav?: { ids: string[]; onNavigate: (noteId: string | null) => void }
}

export function NoteComposer({
  open,
  onClose,
  onSaved,
  initialContent,
  initialCollectionId,
  initialSourceDocIds,
  lockedCollectionId,
  documentId,
  sectionId,
  chunkId,
  noteId,
  variant = "sheet",
  captureKey,
  noteNav,
}: NoteComposerProps) {
  const [editContent, setEditContent] = useState("")
  const [editTitle, setEditTitle] = useState("")
  const [draftId, setDraftId] = useState<string | null>(null)
  const [appendTarget, setAppendTarget] = useState<ExistingNoteSummary | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerFilter, setPickerFilter] = useState("")
  const [existingNotes, setExistingNotes] = useState<ExistingNoteSummary[]>([])
  const [notesLoading, setNotesLoading] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const closingRef = useRef(false)
  const editorRef = useRef<MarkdownEditorHandle | null>(null)
  const appliedCaptureRef = useRef<string | null>(null)
  const [loaded, setLoaded] = useState<{ id: string; draft: NoteDraft; note: Note } | null>(null)
  const editing = Boolean(noteId)
  // Derived, not reset: a stale load belongs to a note that is no longer open.
  const openNote = noteId && loaded?.id === noteId ? loaded : null
  const ready = !noteId || openNote !== null
  const qc = useQueryClient()
  const navigate = useNavigate()

  useEffect(() => {
    if (!open) return
    setEditContent(initialContent ?? "")
    setEditTitle("")
    setDraftId(null)
    setAppendTarget(null)
    setPickerOpen(false)
    setPickerFilter("")
    appliedCaptureRef.current = captureKey ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open || !noteId) return
    let cancelled = false
    void apiGet<Note>(`/notes/${noteId}`)
      .then((note) => {
        if (cancelled) return
        const draft: NoteDraft = {
          content: note.content ?? "",
          title: note.title ?? "",
          tags: note.tags ?? [],
          sourceDocIds: note.source_document_ids ?? [],
        }
        setEditContent(draft.content)
        setEditTitle(draft.title)
        // The baseline is what was loaded, so opening a note is not an edit of
        // it: bound to EMPTY_DRAFT the autosaver would patch on arrival. `note`
        // is kept alongside it (not just its draft projection) because the
        // autosaver's own `bind()` always resets its last-saved note to null --
        // an unedited note is never dirty, so flush() never has one to return.
        setLoaded({ id: noteId, draft, note })
      })
      .catch(() => {
        if (!cancelled) toast.error("Could not open that note")
      })
    return () => {
      cancelled = true
    }
  }, [open, noteId])

  useEffect(() => {
    if (!open || !captureKey) return
    if (appliedCaptureRef.current === captureKey) return
    appliedCaptureRef.current = captureKey
    setEditContent((prev) => appendCapture(prev, initialContent ?? ""))
  }, [open, captureKey, initialContent])

  function handleDraftCreated(saved: Note) {
    setDraftId(saved.id)
    const pending = new Set<string>()
    if (initialCollectionId) pending.add(initialCollectionId)
    if (lockedCollectionId) pending.add(lockedCollectionId)
    for (const cid of pending) {
      void addNoteToCollection(cid, saved.id).catch(() => {})
    }
  }

  const { status: saveStatus, flush, savedNoteId } = useNoteAutosave({
    bindKey: open && ready ? (appendTarget ? null : (noteId ?? NEW_NOTE_KEY)) : null,
    baseline: openNote?.draft ?? EMPTY_DRAFT,
    draft: {
      content: editContent,
      title: editTitle,
      // The composer has no tag UI: send whatever the note already has,
      // never an empty array, so a patch can't undo tags this surface
      // didn't set (auto-tagging lands in the background after creation).
      tags: openNote?.draft.tags ?? [],
      // Same for sources: an opened note keeps its own, or opening it would be an edit.
      sourceDocIds: openNote?.draft.sourceDocIds ?? initialSourceDocIds ?? [],
    },
    enabled: open && !appendTarget,
    createExtras: {
      documentId: documentId ?? null,
      sectionId: sectionId ?? null,
      chunkId: chunkId ?? null,
    },
    onCreated: handleDraftCreated,
    preserveTags: true,
  })

  const linkCompletion = useMemo<NoteLinkCompletionConfig>(
    () => ({
      fetchCandidates: fetchNoteAutocomplete,
      excludeId: () => draftId,
      onPick: (targetId) => {
        const sourceId = draftId ?? savedNoteId()
        if (!sourceId || sourceId === targetId) return
        void createNoteLink(sourceId, targetId, "see-also").catch(() => {})
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draftId],
  )

  const appendMut = useMutation({
    mutationFn: () => patchNote(appendTarget!.id, { content: editContent }),
    onSuccess: (savedNote) => {
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      onSaved(savedNote)
      onClose()
    },
  })

  async function finalize(): Promise<Note | null | "stay"> {
    let saved: Note | null
    try {
      saved = await flush()
    } catch {
      toast.error("Could not save note -- it stays open until saving works")
      return "stay"
    }
    saved = resolveFinalizedNote(saved, openNote?.note ?? null)
    const id = savedNoteId() ?? draftId
    // Only a draft this composer created is discarded when it is left empty.
    // Emptying a note that already existed is an edit, never a deletion.
    if (!editing && id && !editContent.trim()) {
      try {
        await deleteNote(id)
        toast.info("Empty note discarded")
      } catch {
        // orphaned empty draft is harmless
      }
      void qc.invalidateQueries({ queryKey: ["notes"] })
      return null
    }
    return saved
  }

  async function handleDismiss(leave: () => void = onClose) {
    if (closingRef.current) return
    closingRef.current = true
    try {
      if (appendTarget) {
        leave()
        return
      }
      const result = await finalize()
      if (result === "stay") return
      if (result) onSaved(result)
      leave()
    } finally {
      closingRef.current = false
    }
  }

  async function handleOpenFullNote() {
    const result = await finalize()
    if (result === "stay") return
    if (!result) {
      onClose()
      return
    }
    onSaved(result)
    onClose()
    // Where Back returns to. From a docked composer that is this document's
    // reader with the note open in its panel again, not the bare library.
    const from =
      variant === "docked" && documentId
        ? `${window.location.pathname}?doc=${documentId}&note=${result.id}`
        : `${window.location.pathname}${window.location.search}`
    navigate(`/notes/${result.id}`, { state: { from } })
  }

  useNoteSaveShortcut(() => {
    if (appendTarget) appendMut.mutate()
    else void flush().catch(() => {})
  }, open)

  useEffect(() => {
    if (pickerOpen && existingNotes.length === 0 && !notesLoading) {
      setNotesLoading(true)
      apiGet<ExistingNoteSummary[]>("/notes")
        .then(setExistingNotes)
        .catch(() => setExistingNotes([]))
        .finally(() => setNotesLoading(false))
    }
  }, [pickerOpen, existingNotes.length, notesLoading])

  const filteredExistingNotes = useMemo(() => {
    if (!pickerFilter.trim()) return existingNotes
    const lower = pickerFilter.toLowerCase()
    return existingNotes.filter(
      (n) =>
        n.content.toLowerCase().includes(lower) ||
        n.tags.some((t) => t.toLowerCase().includes(lower)),
    )
  }, [existingNotes, pickerFilter])

  function pickAppendTarget(target: ExistingNoteSummary) {
    setAppendTarget(target)
    setPickerOpen(false)
    setPickerFilter("")
    const tail = editContent.trim() || (initialContent ?? "")
    setEditContent(tail ? `${target.content}\n\n---\n\n${tail}` : target.content)
  }

  function clearAppendTarget() {
    setAppendTarget(null)
    setEditContent(initialContent ?? "")
  }

  const isSheet = variant === "sheet"
  if (!isSheet && !open) return null

  const titleField = (
    <input
      value={editTitle}
      onChange={(e) => setEditTitle(e.target.value)}
      placeholder={appendTarget ? "Appending to existing note" : "Untitled note"}
      disabled={!!appendTarget}
      aria-label="Note title"
      className="w-full bg-transparent pr-8 text-h3 font-semibold leading-tight text-ink-1 placeholder:font-normal placeholder:text-ink-3 focus:outline-none disabled:opacity-70"
    />
  )

  const appendControls = (
    <div className="mt-1 flex flex-col gap-2">
      {appendTarget ? (
        <div className="flex items-center gap-2">
          <span className="lum-eyebrow">Append mode</span>
          <span className="flex-1 truncate rounded-sm bg-sunken px-2 py-1 text-caption text-ink-1">
            {firstLine(appendTarget.content)}
          </span>
          <IconButton label="Clear append target" tooltip={false} onClick={clearAppendTarget} className="size-6 [&_svg]:size-3">
            <X />
          </IconButton>
        </div>
      ) : pickerOpen ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 rounded-md border border-hairline bg-raised px-2 py-1 focus-within:ring-2 focus-within:ring-focus">
            <Search aria-hidden size={13} className="text-ink-3" />
            <input
              type="text"
              autoFocus
              value={pickerFilter}
              onChange={(e) => setPickerFilter(e.target.value)}
              placeholder="Search all notes..."
              aria-label="Search all notes"
              className="flex-1 bg-transparent text-caption text-ink-1 placeholder:text-ink-3 focus:outline-none"
            />
            <Button
              variant="ghost"
              onClick={() => {
                setPickerOpen(false)
                setPickerFilter("")
              }}
              className="h-6 px-1.5 text-caption font-normal"
            >
              cancel
            </Button>
          </div>
          <div className="flex max-h-48 flex-col gap-1 overflow-auto">
            {notesLoading && (
              <p className="py-2 text-caption text-ink-2">Loading notes...</p>
            )}
            {!notesLoading && filteredExistingNotes.length === 0 && (
              <p className="py-2 text-caption text-ink-2">No matching notes.</p>
            )}
            {filteredExistingNotes.map((n) => (
              <Button
                key={n.id}
                onClick={() => pickAppendTarget(n)}
                className="h-auto w-full justify-start px-3 py-2 text-left text-caption font-normal"
              >
                <span className="truncate">{firstLine(n.content)}</span>
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <Button
          variant="ghost"
          onClick={() => setPickerOpen(true)}
          className="h-auto w-fit px-0 text-caption font-normal text-ink-2 underline-offset-2 hover:bg-transparent hover:text-ink-1 hover:underline"
        >
          Append to existing note →
        </Button>
      )}
    </div>
  )

  const shortcutsToggle = (
    <IconButton
      label={`Keyboard shortcuts (${getModifierLabel()}+/)`}
      aria-pressed={shortcutsOpen}
      onClick={() => setShortcutsOpen((v) => !v)}
      className={cn("size-7 [&_svg]:size-3.5", shortcutsOpen && "text-ink-1")}
    >
      <Keyboard />
    </IconButton>
  )

  const headerClass = isSheet
    ? "shrink-0 border-b border-hairline px-5 pt-5 pb-3"
    : "shrink-0 border-b border-hairline px-4 pt-3 pb-3"

  const header = isSheet ? (
    <SheetHeader className={headerClass}>
      <SheetTitle className="sr-only">
        {appendTarget ? "Append to note" : "New note"}
      </SheetTitle>
      {titleField}
      <SheetDescription asChild>{appendControls}</SheetDescription>
    </SheetHeader>
  ) : (
    <div className={headerClass}>
      {noteNav && <NoteNavBar noteId={noteId ?? null} nav={noteNav} leave={handleDismiss} />}
      {/* The docked footer has no room left at panel width; the title's right gutter does. */}
      <div className="relative">
        {titleField}
        <div className="absolute right-0 top-1/2 -translate-y-1/2">{shortcutsToggle}</div>
      </div>
      {appendControls}
    </div>
  )

  const body = (
    <>
      {header}

      <div className={`flex min-h-0 flex-1 flex-col ${isSheet ? "px-5 py-4" : "px-4 py-3"}`}>
        <NoteEditor
          layout="editor"
          content={editContent}
          onContentChange={setEditContent}
          linkCompletion={appendTarget ? undefined : linkCompletion}
          editorRef={editorRef}
          autoFocus
          onOpenShortcuts={() => setShortcutsOpen((v) => !v)}
        />
      </div>

      {/* Inline, not a dialog: the docked composer opens nothing over the document. */}
      {shortcutsOpen && (
        <div
          data-testid="composer-shortcuts"
          className={cn("flex max-h-[45%] min-h-0 shrink-0 flex-col border-t border-hairline py-3", isSheet ? "px-5" : "px-4")}
        >
          <NoteShortcuts
            surface="composer"
            compact
            heading={
              <div className="flex items-center gap-1.5">
                <IconButton label="Hide shortcuts" tooltip={false} onClick={() => setShortcutsOpen(false)} className="size-6 [&_svg]:size-3">
                  <X />
                </IconButton>
                <span className="text-caption font-semibold text-ink-1">Note Editor Shortcuts</span>
              </div>
            }
          />
        </div>
      )}

      <div
        className={cn("flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline bg-raised py-3", isSheet ? "px-5" : "px-4")}
      >
        <div
          role="status"
          className="mr-auto flex items-center gap-2 text-caption text-ink-2 [&_svg]:size-3"
        >
          {appendTarget ? (
            <>
              <Kbd>Ctrl+S</Kbd> to save
            </>
          ) : saveStatus === "saving" ? (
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
            <>Autosaves as you type</>
          )}
        </div>
        <VoiceRecordButton
          size="sm"
          label="Dictate"
          onTranscribed={(text) => {
            if (!editorRef.current?.insertDictation(text)) {
              setEditContent((prev) => appendCapture(prev, text))
            }
            toast.success("Dictation added to note")
          }}
          title="Dictate into note (Whisper)"
        />
        {isSheet && shortcutsToggle}
        {appendTarget ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={() => appendMut.mutate()} disabled={!editContent.trim() || appendMut.isPending}>
              {appendMut.isPending ? "Saving..." : "Append"}
            </Button>
          </>
        ) : (
          <>
            <Button
              onClick={() => void handleOpenFullNote()}
              disabled={!editContent.trim()}
              title="Continue in the full note page (tags, collections, links)"
              className="gap-1.5 [&_svg]:size-3"
            >
              <ExternalLink aria-hidden />
              Open full note
            </Button>
            <Button variant="primary" onClick={() => void handleDismiss()}>
              Done
            </Button>
          </>
        )}
      </div>
    </>
  )

  if (!isSheet) {
    return (
      <div data-testid="docked-note-composer" className="flex h-full min-h-0 flex-col overflow-hidden">
        {body}
      </div>
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) void handleDismiss()
      }}
    >
      <SheetContent
        side="right"
        className="flex w-[640px] max-w-full flex-col overflow-hidden p-0 sm:max-w-full"
        onEscapeKeyDown={(e) => {
          if (document.querySelector(".cm-tooltip-autocomplete")) e.preventDefault()
        }}
      >
        {body}
      </SheetContent>
    </Sheet>
  )
}

function NoteNavBar({
  noteId,
  nav,
  leave,
}: {
  noteId: string | null
  nav: NonNullable<NoteComposerProps["noteNav"]>
  leave: (then: () => void) => Promise<void>
}) {
  const at = noteId ? nav.ids.indexOf(noteId) : -1
  const go = (target: string | null) => void leave(() => nav.onNavigate(target))
  const step = "size-6 [&_svg]:size-3.5"
  return (
    <div className="mb-2 flex items-center gap-2">
      <Button variant="ghost" onClick={() => go(null)} className="-ml-1.5 h-6 gap-1 px-1.5 text-caption [&_svg]:size-3">
        <ArrowLeft aria-hidden />
        All notes
      </Button>
      {at >= 0 && nav.ids.length > 1 && (
        <div className="ml-auto flex items-center gap-1 text-caption tabular-nums text-ink-2">
          <IconButton label="Previous note" tooltip={false} onClick={() => go(nav.ids[at - 1])} disabled={at === 0} className={step}>
            <ChevronLeft />
          </IconButton>
          {at + 1} of {nav.ids.length}
          <IconButton label="Next note" tooltip={false} onClick={() => go(nav.ids[at + 1])} disabled={at === nav.ids.length - 1} className={step}>
            <ChevronRight />
          </IconButton>
        </div>
      )}
    </div>
  )
}
