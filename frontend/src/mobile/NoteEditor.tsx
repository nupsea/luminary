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
 * Makes the edit through the browser's own editing, so the phone's undo can take it back;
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
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const area = useVisibleArea()
  const body = useRef<HTMLTextAreaElement>(null)
  const pendingSel = useRef<[number, number] | null>(null)
  const titleChanged = title !== (note?.title ?? "")
  const changed = content !== (note?.content ?? "") || titleChanged

  const fallback = useCallback((text: string, sel: [number, number]) => {
    pendingSel.current = sel
    setContent(text)
  }, [])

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
      edit(el, e, fallback)
    }
    el.addEventListener("beforeinput", onBeforeInput)
    return () => el.removeEventListener("beforeinput", onBeforeInput)
  }, [mode, fallback])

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
    if (el) edit(el, make(el.value, el.selectionStart, el.selectionEnd), fallback)
  }

  // A tick in the rendered note is its task's marker; elsewhere a tap starts writing.
  function onReadTap(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (target.closest("a")) return
    const item = target.closest("li.task-list-item")
    if (item) {
      const items = [...event.currentTarget.querySelectorAll("li.task-list-item")]
      const next = toggleTask(content, items.indexOf(item))
      if (next !== null) setContent(next)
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
            <MarkdownRenderer bracketMath={false}>{content}</MarkdownRenderer>
          </div>
        </div>
      ) : (
        <div className={cn("flex min-h-0 flex-1 flex-col", !typing && "lum-safe-bottom")}>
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
            placeholder="Write, or use the bar above the keyboard for lists and headings."
            autoFocus={!note}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
            className="lum-phone-editor min-h-0 flex-1 resize-none bg-transparent px-5 py-3 text-ink-1 placeholder:text-ink-3 focus-visible:outline-none"
          />
          {typing && <FormatBar onFormat={format} onDone={() => body.current?.blur()} />}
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

/** Formatting over the keyboard. Each button keeps the focus, so the keyboard stays up. */
function FormatBar({
  onFormat,
  onDone,
}: {
  onFormat: (make: Tool[2]) => void
  onDone: () => void
}) {
  const button = (label: string, icon: ReactNode, action: () => void) => (
    <IconButton
      key={label}
      label={label}
      {...TOUCH}
      onPointerDown={(e) => e.preventDefault()}
      onClick={action}
    >
      {icon}
    </IconButton>
  )
  return (
    <div role="toolbar" aria-label="Formatting" className="flex shrink-0 items-center border-t border-hairline bg-raised">
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto px-1">
        {TOOLS.map(([label, icon, make]) => button(label, icon, () => onFormat(make)))}
        <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-hairline" />
        {button("Undo", <Undo2 />, () => document.execCommand("undo"))}
        {button("Redo", <Redo2 />, () => document.execCommand("redo"))}
      </div>
      <div className="border-l border-hairline px-1">{button("Hide the keyboard", <KeyboardOff />, onDone)}</div>
    </div>
  )
}
