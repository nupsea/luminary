import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"

import type { CachedDocument, OutboxEntry } from "./cache"
import { ListSearch } from "./ListSearch"
import { copy, noteMatches, noteStatus, noteSummary, shortDate } from "./noteText"
import type { PhoneNote } from "./outbox"

/** Where a new note is attached: the document and the section on screen when it was begun. */
export interface Attachment {
  documentId: string
  sectionId: string | null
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
  const [query, setQuery] = useState("")
  const shown = notes.filter((note) => noteMatches(note, query))
  return (
    <section className="flex flex-col gap-3">
      {onNew && (
        <Button variant="primary" size="md" onClick={onNew}>
          New note
        </Button>
      )}
      <ListSearch count={notes.length} label="Find a note" value={query} onChange={setQuery} />
      {notes.length === 0 && onNew && <p className="text-ui text-ink-2">No notes yet.</p>}
      {notes.length > 0 && shown.length === 0 && <p className="text-ui text-ink-2">No note matches.</p>}
      <ul className={cn("flex flex-col divide-y divide-hairline", shown.length > 0 && "border-y border-hairline")}>
        {shown.map((note) => {
          const doc = note.documentId ? docs.get(note.documentId) : undefined
          const state = noteStatus(note)
          const { label, preview } = noteSummary(note)
          return (
            <li key={note.id}>
              <Button
                variant="ghost"
                onClick={() => onOpen(note)}
                className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-none px-0 py-3 text-left"
              >
                <span className="line-clamp-1 text-title font-semibold text-ink-1">{label}</span>
                {preview && <span className="line-clamp-1 text-ui text-ink-2">{preview}</span>}
                <span className={cn("text-caption", note.error ? "text-negative-fg" : "text-ink-3")}>
                  {[shortDate(note.updatedAt), doc?.title, state].filter(Boolean).join(" · ")}
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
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
