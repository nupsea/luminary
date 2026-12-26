import {
  ArrowLeft,
  Bold,
  Code,
  Copy,
  Eye,
  Heading2,
  Italic,
  KeyboardOff,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Pencil,
  Quote,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react"
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"

import { useBack } from "./back"
import type { CachedDocument, NoteDraft } from "./cache"
import { dropDraft, keepDraft } from "./draft"
import { EditHistory } from "./editHistory"
import {
  apply,
  type Block,
  type Edit,
  type Inline,
  insertLink,
  listBreak,
  toggleBlock,
  toggleInline,
  toggleTask,
} from "./markdownEdit"
import type { Attachment } from "./Notes"
import { copy, noteStatus } from "./noteText"
import type { NoteWrite, PhoneNote } from "./outbox"
import { TOUCH } from "./touch"
import { useVisibleArea } from "./useVisibleArea"

type Mode = "read" | "write"

/**
 * Makes the edit through the browser's own editing, so the caret and the keyboard follow it;
 * where that is refused, sets the text and leaves the selection to be placed after render.
 */
function edit(el: HTMLTextAreaElement, e: Edit, fallback: (text: string, sel: [number, number]) => void) {
  el.focus()
  el.setSelectionRange(e.from, e.to)
  const done = e.insert
    ? document.execCommand("insertText", false, e.insert)
    : e.from === e.to || document.execCommand("delete")
  if (done) el.setSelectionRange(e.selStart, e.selEnd)
  else fallback(apply(el.value, e), [e.selStart, e.selEnd])
}

/**
 * A note being read, written or edited (#653, #655). Closing saves what changed: on a phone the
 * back gesture is how a note is finished, and text typed must never be dropped by it.
 */
export function NoteEditor({
  server,
  note,
  attach,
  restored,
  doc,
  onWrite,
  onClose,
  onOpenDocument,
}: {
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
  const [mode, setMode] = useState<Mode>(!restored && note?.content.trim() ? "read" : "write")
  const [typing, setTyping] = useState(false)
  // Redraws the rendered note on a tick: its renderer passes `checked` only when true, and a
  // checkbox whose prop goes away keeps the tick it had.
  const [ticks, setTicks] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const area = useVisibleArea()
  const body = useRef<HTMLTextAreaElement>(null)
  const pendingSel = useRef<[number, number] | null>(null)
  // The selection when the note last changed or lost the focus: a tap on the bar may take
  // the focus first, on iOS.
  const lastSel = useRef<[number, number]>([0, 0])
  const [steps] = useState(() => new EditHistory())
  // Set while the editor makes its own edit, whose input event is not typing.
  const own = useRef(false)
  const titleChanged = title !== (note?.title ?? "")
  const changed = content !== (note?.content ?? "") || titleChanged

  const fallback = useCallback((text: string, sel: [number, number]) => {
    pendingSel.current = sel
    setContent(text)
  }, [])

  /** An edit of the editor's own, kept as one step to undo. */
  const step = useCallback(
    (el: HTMLTextAreaElement, e: Edit, sel: [number, number]) => {
      steps.record({ text: el.value, sel }, Date.now(), false)
      own.current = true
      try {
        edit(el, e, fallback)
      } finally {
        own.current = false
      }
      lastSel.current = [e.selStart, e.selEnd]
    },
    [steps, fallback],
  )

  useEffect(() => {
    if (changed) keepDraft({ server, note, attach, title, content })
  }, [changed, server, note, attach, title, content])

  useLayoutEffect(() => {
    const sel = pendingSel.current
    if (!sel || !body.current) return
    pendingSel.current = null
    body.current.setSelectionRange(sel[0], sel[1])
  }, [content])

  // Native beforeinput: React's synthetic one does not say which kind of input is coming.
  useEffect(() => {
    const el = body.current
    if (!el) return
    const onBeforeInput = (ev: InputEvent) => {
      if (ev.inputType !== "insertLineBreak" && ev.inputType !== "insertParagraph") return
      const e = listBreak(el.value, el.selectionStart, el.selectionEnd)
      if (!e) return
      ev.preventDefault()
      step(el, e, [el.selectionStart, el.selectionEnd])
    }
    el.addEventListener("beforeinput", onBeforeInput)
    return () => el.removeEventListener("beforeinput", onBeforeInput)
  }, [mode, step])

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

  function write() {
    setMode("write")
    requestAnimationFrame(() => {
      const el = body.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }

  function format(make: (text: string, start: number, end: number) => Edit) {
    const el = body.current
    if (!el) return
    const sel: [number, number] =
      document.activeElement === el ? [el.selectionStart, el.selectionEnd] : lastSel.current
    step(el, make(el.value, sel[0], sel[1]), sel)
  }

  function undoRedo(command: "undo" | "redo") {
    const el = body.current
    if (!el) return
    const now = { text: el.value, sel: [el.selectionStart, el.selectionEnd] as [number, number] }
    const to = command === "undo" ? steps.undo(now) : steps.redo(now)
    if (!to) return
    el.focus()
    fallback(to.text, to.sel)
    lastSel.current = to.sel
  }

  // A tick in the rendered note is its task's marker; elsewhere a tap starts writing.
  function onReadTap(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (target.closest("a")) return
    const item = target.closest("li.task-list-item")
    if (item) {
      const items = [...event.currentTarget.querySelectorAll("li.task-list-item")]
      const next = toggleTask(content, items.indexOf(item))
      if (next === null) return
      steps.record({ text: content, sel: lastSel.current }, Date.now(), false)
      setContent(next)
      setTicks((n) => n + 1)
      return
    }
    write()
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
        {mode === "write" && content.trim() ? (
          <IconButton label="Preview" {...TOUCH} onClick={() => setMode("read")}>
            <Eye />
          </IconButton>
        ) : (
          mode === "read" && (
            <IconButton label="Edit" {...TOUCH} onClick={() => write()}>
              <Pencil />
            </IconButton>
          )
        )}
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

      {(confirming || error || restored || state || doc) && (
        <div className="flex shrink-0 flex-col gap-2 px-5 pt-3">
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
                In {doc.title}
              </Button>
            ) : (
              <p className="text-caption text-ink-3">In {doc.title}</p>
            ))}
        </div>
      )}

      {mode === "read" ? (
        <div className="lum-safe-bottom min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {title.trim() && <h1 className="lum-phone-note-title pb-2">{title}</h1>}
          <div className="lum-phone-prose" onClick={onReadTap}>
            <MarkdownRenderer key={ticks} bracketMath={false}>
              {content}
            </MarkdownRenderer>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <input
            aria-label="Title"
            placeholder="Title"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            className="lum-phone-note-title shrink-0 bg-transparent px-5 pt-3 placeholder:text-ink-3 focus-visible:outline-none"
          />
          <textarea
            ref={body}
            aria-label="Note"
            placeholder="Write, or use the bar at the bottom for lists and headings."
            autoFocus={!note}
            value={content}
            onChange={(e) => {
              if (!own.current) steps.record({ text: content, sel: lastSel.current }, Date.now(), true)
              setContent(e.target.value)
              lastSel.current = [e.target.selectionStart, e.target.selectionEnd]
            }}
            onFocus={() => setTyping(true)}
            onBlur={(e) => {
              lastSel.current = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]
              setTyping(false)
            }}
            className="lum-phone-editor min-h-0 flex-1 resize-none bg-transparent px-5 py-3 text-ink-1 placeholder:text-ink-3 focus-visible:outline-none"
          />
          <FormatBar
            typing={typing}
            onFormat={format}
            onHistory={undoRedo}
            onDone={() => body.current?.blur()}
          />
        </div>
      )}
    </article>
  )
}

type Tool = [string, ReactNode, (text: string, start: number, end: number) => Edit]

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
