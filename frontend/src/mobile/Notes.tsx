import { ArrowLeft, Copy } from "lucide-react"
import { useState } from "react"

import { Button, IconButton } from "@/components/ui/button"
import { Input, Textarea } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"

import type { CachedDocument, NoteDraft, OutboxEntry } from "./cache"
import type { NoteWrite, PhoneNote } from "./outbox"

/** Where a new note is attached: the document and the section on screen when it was begun. */
export interface Attachment {
  documentId: string
  sectionId: string | null
}

function noteLabel(note: { title: string | null; content: string }): string {
  return note.title?.trim() || note.content.trim().split("\n")[0] || "Untitled"
}

function status(note: PhoneNote): string | null {
  if (note.error) return `Not sent: ${note.error}`
  return note.unsent ? "Not sent yet" : null
}

export function NotesList({
  notes,
  docs,
  onOpen,
  onNew,
}: {
  notes: PhoneNote[]
  docs: Map<string, CachedDocument>
  onOpen: (note: PhoneNote) => void
  onNew?: () => void
}) {
  return (
    <section className="flex flex-col gap-3">
      {onNew && (
        <Button variant="primary" size="md" onClick={onNew}>
          New note
        </Button>
      )}
      {notes.length === 0 && onNew && <p className="text-ui text-ink-2">No notes yet.</p>}
      <ul className={cn("flex flex-col divide-y divide-hairline", notes.length > 0 && "border-y border-hairline")}>
        {notes.map((note) => {
          const doc = note.documentId ? docs.get(note.documentId) : undefined
          const state = status(note)
          return (
            <li key={note.id}>
              <Button
                variant="ghost"
                onClick={() => onOpen(note)}
                className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-none px-0 py-3 text-left"
              >
                <span className="line-clamp-2 text-body text-ink-1">{noteLabel(note)}</span>
                <span className={cn("text-caption", note.error ? "text-negative-fg" : "text-ink-3")}>
                  {[doc?.title, state].filter(Boolean).join(" · ") || "Note"}
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

async function copy(text: string, setError: (e: string) => void) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    setError("The text could not be copied. Select it and copy it instead.")
  }
}

/**
 * A note being written or edited (#653, #655). Closing saves what changed: on a phone the back
 * gesture is how a note is finished, and text typed must never be dropped by it.
 */
export function NoteEditor({
  note,
  attach,
  doc,
  onWrite,
  onClose,
  onOpenDocument,
}: {
  note: PhoneNote | null
  attach: Attachment | null
  doc: CachedDocument | undefined
  onWrite: (write: NoteWrite) => Promise<void>
  onClose: () => void
  onOpenDocument?: () => void
}) {
  const [title, setTitle] = useState(note?.title ?? "")
  const [content, setContent] = useState(note?.content ?? "")
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const titleChanged = title !== (note?.title ?? "")
  const changed = content !== (note?.content ?? "") || titleChanged

  async function run(write: NoteWrite) {
    try {
      await onWrite(write)
      onClose()
    } catch (err) {
      setError(`This phone could not save the note: ${String(err)}`)
    }
  }

  function close() {
    if (!changed || !content.trim()) return onClose()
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

  const state = note && status(note)
  return (
    <article className="flex flex-col gap-3">
      <header className="flex items-center gap-2">
        <IconButton label="Save and close" tooltip={false} onClick={close}>
          <ArrowLeft />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-1">{note ? "Note" : "New note"}</h2>
        {note && (
          <IconButton label="Copy the text" tooltip={false} onClick={() => void copy(content, setError)}>
            <Copy />
          </IconButton>
        )}
      </header>
      {doc &&
        (onOpenDocument ? (
          <Button variant="ghost" size="sm" className="self-start px-0 text-ink-2" onClick={onOpenDocument}>
            In {doc.title}
          </Button>
        ) : (
          <p className="text-caption text-ink-3">In {doc.title}</p>
        ))}
      {state && <Notice tone={note?.error ? "caution" : "info"}>{state}</Notice>}
      <Input placeholder="Title (optional)" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      <Textarea
        aria-label="Note"
        autoFocus={!note}
        rows={12}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      <div className="flex gap-2">
        <Button variant="primary" size="md" disabled={!changed || !content.trim()} onClick={close}>
          Save
        </Button>
        {note && !confirming && (
          <Button size="md" onClick={() => setConfirming(true)}>
            Delete
          </Button>
        )}
      </div>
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
    </article>
  )
}

/** Notes written for a server this phone is no longer paired with: shown, never sent here. */
export function HeldNotes({
  entries,
  onDiscard,
}: {
  entries: OutboxEntry[]
  onDiscard: (entry: OutboxEntry) => Promise<void>
}) {
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState<number>()
  if (entries.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <Notice tone="caution">
        {entries.length === 1 ? "A note" : `${entries.length} notes`} written for another server
        {entries.length === 1 ? " is" : " are"} still on this phone. Pair with that server again to send
        {entries.length === 1 ? " it" : " them"}, or copy the text.
      </Notice>
      <ul className="flex flex-col divide-y divide-hairline border-y border-hairline">
        {entries.map((entry) => (
          <li key={entry.seq} className="flex flex-col gap-2 py-3">
            <p className="whitespace-pre-wrap text-ui text-ink-1">{entry.draft!.content}</p>
            <p className="text-caption text-ink-3">For {new URL(entry.server).host}</p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void copy(entry.draft!.content, setError)}>
                Copy
              </Button>
              {confirming === entry.seq ? (
                <Button variant="danger" size="sm" onClick={() => void onDiscard(entry)}>
                  Discard for good
                </Button>
              ) : (
                <Button size="sm" onClick={() => setConfirming(entry.seq)}>
                  Discard
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="text-caption text-negative-fg">{error}</p>}
    </section>
  )
}
