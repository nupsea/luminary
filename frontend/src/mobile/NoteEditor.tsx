import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import {
  ArrowLeft,
  Bold,
  CalendarDays,
  Code,
  Copy,
  Heading2,
  Italic,
  KeyboardOff,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Quote,
  Redo2,
  Trash2,
  Type,
  Undo2,
} from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"

import { redrawImages } from "@/components/notes/liveMarkdown"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { cn } from "@/lib/utils"

import { useBack } from "./back"
import type { CachedDocument, NoteDraft, ReadingCache } from "./cache"
import { dropDraft, keepDraft } from "./draft"
import { useHeldImages } from "./heldImages"
import { imagePathsIn, NOTE_IMAGES } from "./images"
import { liveNoteExtensions, type MakeEdit, redoEdit, runEdit, undoEdit } from "./liveNote"
import { type Block, type Inline, insertDate, insertLink, toggleBlock, toggleInline } from "./markdownEdit"
import { openLink } from "./native"
import type { Attachment } from "./Notes"
import { copy, noteStatus } from "./noteText"
import type { NoteWrite, PhoneNote } from "./outbox"
import { TOUCH } from "./touch"
import { TypeSettings } from "./TypeSettings"
import { useVisibleArea } from "./useVisibleArea"

/**
 * A note being read, written or edited (#653, #655), on one surface: it renders as it is
 * written, and with the keyboard down it reads as rendered (liveNote.ts). Closing saves what
 * changed: on a phone the back gesture is how a note is finished, and text typed must never be
 * dropped by it.
 */
export function NoteEditor({
  cache,
  noteImages,
  server,
  note,
  attach,
  restored,
  doc,
  onWrite,
  onClose,
  onOpenDocument,
}: {
  cache: ReadingCache
  /** Bumped when a sync has saved note images, so ones that arrived are drawn. */
  noteImages: number
  server: string
  note: PhoneNote | null
  attach: Attachment | null
  /** What was being written when the app last closed, in place of the note's saved text. */
  restored?: { title: string; content: string }
  doc: CachedDocument | undefined
  onWrite: (write: NoteWrite) => Promise<void>
  onClose: () => void
  onOpenDocument?: () => void
}) {
  const [title, setTitle] = useState(restored?.title ?? note?.title ?? "")
  const [content, setContent] = useState(restored?.content ?? note?.content ?? "")
  const [typing, setTyping] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [styling, setStyling] = useState(false)
  const [error, setError] = useState<string>()
  const area = useVisibleArea()
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  // The images the note named when it opened: the phone has no way to add one.
  const [named] = useState(() => [...imagePathsIn([content], null)])
  const imageUrls = useHeldImages(cache, NOTE_IMAGES, noteImages, named)
  const imagesNow = useRef(imageUrls)
  const titleChanged = title !== (note?.title ?? "")
  const changed = content !== (note?.content ?? "") || titleChanged

  // Built once: the editor holds the text, and `content` follows it. A new note, or one
  // brought back after the app closed, starts with the keyboard up at the end of its text.
  const opened = useRef({ text: content, write: !note || Boolean(restored) })
  useEffect(() => {
    if (!host.current) return
    const { text, write } = opened.current
    const v = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: text,
        selection: { anchor: text.length },
        extensions: liveNoteExtensions({
          placeholder: "Write, or use the bar at the bottom for lists and headings.",
          onChange: setContent,
          onFocusChange: setTyping,
          onOpenLink: (url) => void openLink(url).catch(() => {}),
          imageUrls: () => imagesNow.current,
        }),
      }),
    })
    view.current = v
    if (write) v.focus()
    return () => {
      view.current = null
      v.destroy()
    }
  }, [])

  // The editor reads the copies when it draws a block; a new set redraws the blocks.
  useEffect(() => {
    imagesNow.current = imageUrls
    view.current?.dispatch({ effects: redrawImages.of(null) })
  }, [imageUrls])

  useEffect(() => {
    if (changed) keepDraft({ server, note, attach, title, content })
  }, [changed, server, note, attach, title, content])

  async function run(write: NoteWrite) {
    try {
      await onWrite(write)
      dropDraft()
      onClose()
    } catch (err) {
      setError(`This phone could not save the note: ${String(err)}`)
    }
  }

  function close() {
    if (!changed || !content.trim()) {
      dropDraft()
      return onClose()
    }
    if (!note) {
      const draft: NoteDraft = {
        content,
        title: title.trim() || null,
        documentId: attach?.documentId ?? null,
        sectionId: attach?.sectionId ?? null,
      }
      return void run({ kind: "create", draft })
    }
    const draft: NoteDraft = {
      content,
      // Unchanged, the server keeps its own title, which may be generated.
      title: titleChanged ? title.trim() : null,
      documentId: note.documentId,
      sectionId: note.sectionId,
    }
    void run({ kind: "update", noteId: note.id, baseRev: note.rev, draft })
  }

  useBack(close)

  function format(make: MakeEdit) {
    if (view.current) runEdit(view.current, make)
  }

  function history(command: "undo" | "redo") {
    const v = view.current
    if (!v) return
    if (command === "undo") undoEdit(v)
    else redoEdit(v)
  }

  const state = note && noteStatus(note)
  return (
    <article
      className="fixed inset-x-0 z-20 flex flex-col bg-canvas"
      style={{ top: area.top, height: area.height }}
    >
      <header className="lum-safe-top flex shrink-0 items-center gap-1 border-b border-hairline px-2 pb-1">
        <IconButton label="Save and close" {...TOUCH} onClick={close}>
          <ArrowLeft />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-ui text-ink-2">{note ? "Note" : "New note"}</h2>
        {changed && content.trim() && (
          <Button variant="primary" size="sm" onClick={close}>
            Save
          </Button>
        )}
        <IconButton
          label="Text size and page"
          {...TOUCH}
          aria-expanded={styling}
          onClick={() => setStyling((v) => !v)}
        >
          <Type />
        </IconButton>
        {content.trim() && (
          <IconButton
            label="Copy the text"
            {...TOUCH}
            onClick={() => void copy(content, setError)}
          >
            <Copy />
          </IconButton>
        )}
        {note && (
          <IconButton
            label="Delete"
            {...TOUCH}
            aria-expanded={confirming}
            onClick={() => setConfirming((c) => !c)}
          >
            <Trash2 />
          </IconButton>
        )}
      </header>

      {(styling || confirming || error || restored || state || doc) && (
        <div className="flex shrink-0 flex-col gap-2 px-5 pt-3">
          {styling && <TypeSettings />}
          {note && confirming && (
            <div className="flex flex-col gap-2 rounded-md border border-hairline p-3 text-ui text-ink-1">
              <p>Delete this note here and on your computer?</p>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void run({ kind: "delete", noteId: note.id, baseRev: note.rev })}
                >
                  Delete
                </Button>
                <Button size="sm" onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </div>
            </div>
          )}
          {error && <p className="text-caption text-negative-fg">{error}</p>}
          {restored && <Notice tone="info">Back where you were writing when the app closed.</Notice>}
          {state && <Notice tone={note?.error ? "caution" : "info"}>{state}</Notice>}
          {doc &&
            (onOpenDocument ? (
              <Button variant="ghost" size="sm" className="self-start px-0 text-ink-2" onClick={onOpenDocument}>
                In {humanizeTitle(doc.title)}
              </Button>
            ) : (
              <p className="text-caption text-ink-3">In {humanizeTitle(doc.title)}</p>
            ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <input
          aria-label="Title"
          placeholder="Title"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          className="lum-phone-note-title shrink-0 bg-transparent px-5 pt-3 placeholder:text-ink-3 focus-visible:outline-none"
        />
        <div ref={host} className="lum-phone-editor min-h-0 flex-1 text-ink-1" />
        <FormatBar
          typing={typing}
          onFormat={format}
          onHistory={history}
          onDone={() => view.current?.contentDOM.blur()}
        />
      </div>
    </article>
  )
}

type Tool = [string, ReactNode, MakeEdit]

const block = (kind: Block) => (t: string, s: number, e: number) => toggleBlock(t, s, e, kind)
const inline = (kind: Inline) => (t: string, s: number, e: number) => toggleInline(t, s, e, kind)

const TOOLS: Tool[] = [
  ["Heading", <Heading2 key="h" />, block("heading")],
  ["Bold", <Bold key="b" />, inline("bold")],
  ["Italic", <Italic key="i" />, inline("italic")],
  ["Bulleted list", <List key="l" />, block("bullet")],
  ["Checklist", <ListChecks key="t" />, block("task")],
  ["Numbered list", <ListOrdered key="n" />, block("numbered")],
  ["Quote", <Quote key="q" />, block("quote")],
  ["Code", <Code key="c" />, inline("code")],
  ["Link", <Link key="a" />, insertLink],
  ["Today's date", <CalendarDays key="d" />, insertDate],
]

/**
 * Formatting over the keyboard, there for as long as the note is being written. A cancelled
 * mousedown keeps the focus, so the keyboard stays up; a cancelled pointerdown would, on iOS,
 * cancel the tap's click too, and the bar would do nothing.
 */
function FormatBar({
  typing,
  onFormat,
  onHistory,
  onDone,
}: {
  typing: boolean
  onFormat: (make: Tool[2]) => void
  onHistory: (command: "undo" | "redo") => void
  onDone: () => void
}) {
  const button = (label: string, icon: ReactNode, action: () => void) => (
    <IconButton
      key={label}
      label={label}
      {...TOUCH}
      onMouseDown={(e) => e.preventDefault()}
      onClick={action}
    >
      {icon}
    </IconButton>
  )
  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className={cn("flex shrink-0 items-center border-t border-hairline bg-raised", !typing && "lum-safe-bottom")}
    >
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto px-1">
        {TOOLS.map(([label, icon, make]) => button(label, icon, () => onFormat(make)))}
      </div>
      {/* Pinned, so undo is never scrolled out of reach behind the formatting. */}
      <div className="flex shrink-0 items-center border-l border-hairline px-1">
        {button("Undo", <Undo2 />, () => onHistory("undo"))}
        {button("Redo", <Redo2 />, () => onHistory("redo"))}
        {typing && button("Hide the keyboard", <KeyboardOff />, onDone)}
      </div>
    </div>
  )
}
