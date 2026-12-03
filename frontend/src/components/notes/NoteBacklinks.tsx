import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowDownLeft, ArrowUpRight, Link2, Trash2 } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { Button, IconButton } from "@/components/ui/button"

const TINY = "h-5 px-1.5 text-eyebrow tracking-normal"
import {
  deleteNoteLink,
  fetchNoteLinks,
  type NoteLinkItem,
} from "@/lib/notesApi"

interface NoteBacklinksProps {
  noteId: string
  /** Absent = links render read-only (surfaces without note navigation). */
  onOpenNote?: (noteId: string) => void
}

function LinkRow({
  item,
  direction,
  ownerNoteId,
  onOpenNote,
}: {
  item: NoteLinkItem
  direction: "outgoing" | "incoming"
  ownerNoteId: string
  onOpenNote?: (noteId: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const qc = useQueryClient()

  async function handleDelete() {
    // item.note_id is always the OTHER note; the link row itself lives on the
    // source side, so incoming deletes go through the other note's id.
    const [src, dst] =
      direction === "outgoing" ? [ownerNoteId, item.note_id] : [item.note_id, ownerNoteId]
    try {
      await deleteNoteLink(src, dst, item.link_type)
    } catch {
      // row stays; refetch below shows the truth either way
    }
    void qc.invalidateQueries({ queryKey: ["note-links", ownerNoteId] })
  }

  return (
    <div className="group flex items-center gap-2 rounded-md border border-hairline px-2.5 py-1">
      {direction === "outgoing" ? (
        <ArrowUpRight aria-label="Links to" size={12} className="shrink-0 text-ink-3" />
      ) : (
        <ArrowDownLeft aria-label="Linked from" size={12} className="shrink-0 text-ink-3" />
      )}
      {onOpenNote ? (
        <Button
          variant="ghost"
          onClick={() => onOpenNote(item.note_id)}
          title="Open linked note"
          className="h-6 min-w-0 flex-1 justify-start px-0 text-left text-caption font-normal text-ink-1 hover:bg-transparent hover:underline"
        >
          <span className="truncate">{item.preview || "Untitled note"}</span>
        </Button>
      ) : (
        <span className="min-w-0 flex-1 truncate text-caption text-ink-1">{item.preview || "Untitled note"}</span>
      )}
      <span className="shrink-0 rounded-full bg-sunken px-1.5 py-0.5 text-eyebrow tracking-normal text-ink-2">
        {item.link_type}
      </span>
      {confirming ? (
        <span className="flex shrink-0 items-center gap-1">
          <Button variant="danger" onClick={() => void handleDelete()} className={TINY}>
            Remove
          </Button>
          <Button onClick={() => setConfirming(false)} className={TINY}>
            Keep
          </Button>
        </span>
      ) : (
        <IconButton
          label="Remove link"
          onClick={() => setConfirming(true)}
          className="size-5 shrink-0 opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3"
        >
          <Trash2 />
        </IconButton>
      )}
    </div>
  )
}

export function NoteBacklinks({ noteId, onOpenNote }: NoteBacklinksProps) {
  const { data, isLoading } = useQuery({
    queryKey: ["note-links", noteId],
    queryFn: () => fetchNoteLinks(noteId),
    staleTime: 10_000,
  })

  const outgoing = data?.outgoing ?? []
  const incoming = data?.incoming ?? []

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-hairline pt-3">
      <div className="flex items-center gap-2 text-ink-2">
        <Link2 aria-hidden size={12} />
        <span className="lum-eyebrow">Links</span>
      </div>
      {isLoading ? (
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full rounded-md" />
          <Skeleton className="h-7 w-2/3 rounded-md" />
        </div>
      ) : outgoing.length === 0 && incoming.length === 0 ? (
        <p className="text-caption italic text-ink-2">
          No links yet -- type [[ in the editor to connect notes.
        </p>
      ) : (
        <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
          {outgoing.map((item) => (
            <LinkRow
              key={item.id}
              item={item}
              direction="outgoing"
              ownerNoteId={noteId}
              onOpenNote={onOpenNote}
            />
          ))}
          {incoming.map((item) => (
            <LinkRow
              key={item.id}
              item={item}
              direction="incoming"
              ownerNoteId={noteId}
              onOpenNote={onOpenNote}
            />
          ))}
        </div>
      )}
    </div>
  )
}
