import { ArrowLeft, ListTree, SquarePen } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { sectionTitle } from "@/components/reader/sectionTitle"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { detailFromError } from "@/lib/apiClient"

import type { CachedContent, CachedDocument, ReadingCache, SectionText } from "./cache"
import { type Attachment, HeldNotes, NoteEditor, NotesList } from "./Notes"
import { heldElsewhere, type PhoneNote } from "./outbox"
import { type Place, placeOf } from "./place"
import { type Goto, SectionFlow } from "./SectionFlow"
import type { Pairing } from "./server"
import { isRevoked, isUnreachable, saveDocumentImages, saveDocumentText, sectionsOf } from "./sync"
import { type SyncState, usePhoneLibrary } from "./usePhoneLibrary"

const REVOKED =
  "This phone's pairing was revoked, and the documents it saved are gone. Notes not yet sent stay here. Forget it, then pair again."
const OFFLINE = "Offline. Documents you opened before still read."

/** Stages whose sections exist; anything earlier has nothing to read yet. */
const READABLE = new Set(["complete", "enriching"])

type Tab = "documents" | "notes"
type Editing = { note: PhoneNote | null; attach: Attachment | null }

/**
 * The paired phone's library (#454) and notes (#455): the lists follow the server's change feed,
 * a document's text is saved the first time it is opened, and notes are written to an outbox
 * that is sent whenever the server can be reached.
 */
export function Library({ pairing, onForget }: { pairing: Pairing; onForget: () => Promise<void> }) {
  const lib = usePhoneLibrary(pairing.server)
  const { cache, docs, saved, notes, sync } = lib
  const [tab, setTab] = useState<Tab>("documents")
  const [reading, setReading] = useState<{ doc: CachedDocument; at?: string } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const docsById = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs])
  const canOpen = (doc: CachedDocument) => saved.has(doc.id) || (READABLE.has(doc.stage) && sync !== "offline")

  async function forget() {
    if (cache) await cache.clear()
    await onForget()
  }

  if (editing && cache) {
    const doc = docsById.get(editing.note?.documentId ?? editing.attach?.documentId ?? "")
    const at = editing.note?.sectionId ?? undefined
    return (
      <NoteEditor
        note={editing.note}
        attach={editing.attach}
        doc={doc}
        onWrite={lib.write}
        onClose={() => setEditing(null)}
        onOpenDocument={
          doc && editing.note && canOpen(doc)
            ? () => {
                setEditing(null)
                setReading({ doc, at })
              }
            : undefined
        }
      />
    )
  }

  if (reading && cache && sync !== "revoked") {
    return (
      <Reader
        cache={cache}
        doc={reading.doc}
        at={reading.at}
        notes={notes.filter((n) => n.documentId === reading.doc.id)}
        onBack={() => setReading(null)}
        onSaved={lib.onSaved}
        onRevoked={lib.onRevoked}
        onNote={(note, attach) => setEditing({ note, attach })}
      />
    )
  }

  const unsent = notes.filter((n) => n.unsent).length
  return (
    <section className="flex flex-col gap-3">
      <SyncLine state={sync} onRetry={lib.retry} />
      {lib.notices.length > 0 && (
        <Notice
          tone="info"
          action={
            <Button size="sm" onClick={lib.clearNotices}>
              OK
            </Button>
          }
        >
          {lib.notices.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </Notice>
      )}
      <SegmentedControl
        label="Show"
        value={tab}
        options={[
          { value: "documents", label: "Documents" },
          { value: "notes", label: unsent > 0 ? `Notes (${unsent} not sent)` : "Notes" },
        ]}
        onChange={setTab}
        className="self-start"
      />
      {tab === "notes" && (
        <>
          <NotesList
            notes={notes}
            docs={docsById}
            onOpen={(note) => setEditing({ note, attach: null })}
            onNew={() => setEditing({ note: null, attach: null })}
          />
          <HeldNotes entries={heldElsewhere(lib.outbox, pairing.server)} onDiscard={lib.discardHeld} />
        </>
      )}
      {tab === "documents" && (
        <DocumentList
          docs={docs}
          saved={saved}
          empty={sync === "synced"}
          canOpen={canOpen}
          onOpen={(doc) => setReading({ doc })}
        />
      )}
      <ServerFooter pairing={pairing} unsent={unsent} onForget={forget} />
    </section>
  )
}

function DocumentList({
  docs,
  saved,
  empty,
  canOpen,
  onOpen,
}: {
  docs: CachedDocument[]
  saved: Set<string>
  empty: boolean
  canOpen: (doc: CachedDocument) => boolean
  onOpen: (doc: CachedDocument) => void
}) {
  if (docs.length === 0) {
    return empty ? (
      <p className="text-ui text-ink-2">Nothing in this library yet. Add documents on your computer.</p>
    ) : null
  }
  return (
    <ul className="flex flex-col divide-y divide-hairline border-y border-hairline">
      {docs.map((doc) => (
        <li key={doc.id}>
          <Button
            variant="ghost"
            disabled={!canOpen(doc)}
            onClick={() => onOpen(doc)}
            className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-none px-0 py-3 text-left"
          >
            <span className="text-body text-ink-1">{doc.title}</span>
            <span className="text-caption text-ink-3">
              {doc.kind}
              {saved.has(doc.id) && " · on this phone"}
              {!READABLE.has(doc.stage) && doc.stage !== "error" && " · importing"}
            </span>
          </Button>
        </li>
      ))}
    </ul>
  )
}

function SyncLine({ state, onRetry }: { state: SyncState; onRetry?: () => void }) {
  if (state === "synced") return null
  if (state === "syncing") return <p className="text-caption text-ink-3">Syncing...</p>
  if (state === "revoked") return <Notice tone="negative">{REVOKED}</Notice>
  const message = state === "offline" ? OFFLINE : state.error
  return (
    <Notice
      tone={state === "offline" ? "info" : "caution"}
      action={
        onRetry && (
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        )
      }
    >
      {message}
    </Notice>
  )
}

type ReaderState =
  | { kind: "loading" }
  | { kind: "ready"; content: CachedContent; note?: string }
  | { kind: "missing"; message: string }

/** The section being read, where a new note is attached. */
function sectionOnScreen(root: HTMLElement | null): string | null {
  const boxes = [...(root?.querySelectorAll<HTMLElement>("[data-section-id]") ?? [])].map((el) => {
    const rect = el.getBoundingClientRect()
    return { id: el.dataset.sectionId!, top: rect.top, height: rect.height }
  })
  return placeOf(boxes)?.sectionId ?? null
}

function Reader({
  cache,
  doc,
  at,
  notes,
  onBack,
  onSaved,
  onRevoked,
  onNote,
}: {
  cache: ReadingCache
  doc: CachedDocument
  at?: string
  notes: PhoneNote[]
  onBack: () => void
  onSaved: () => void
  onRevoked: () => void
  onNote: (note: PhoneNote | null, attach: Attachment | null) => void
}) {
  const textRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<ReaderState>({ kind: "loading" })
  // undefined until the saved place is read: the text is drawn from it, not moved to it after.
  const [start, setStart] = useState<Goto | null>()
  const [jump, setJump] = useState<Goto | null>(null)
  const [contents, setContents] = useState(false)
  const [imagesSaved, setImagesSaved] = useState(0)
  const imageUrls = useHeldImages(cache, doc.id, imagesSaved)

  useEffect(() => {
    let live = true
    void (async () => {
      const place = await cache.place(doc.id)
      const held = await cache.content(doc.id)
      if (!live) return
      // A note opened from the notes list starts at its section, over the saved place.
      const from = at ? { sectionId: at, fraction: 0 } : place
      setStart(from ? { place: from, n: 0 } : null)
      if (held) setState({ kind: "ready", content: held })
      let fresh: CachedContent
      try {
        fresh = await saveDocumentText(cache, doc.id)
        if (!live) return
        setState({ kind: "ready", content: fresh })
        onSaved()
      } catch (err) {
        if (!live) return
        if (isRevoked(err)) return onRevoked()
        const why = isUnreachable(err)
          ? "Offline"
          : detailFromError(err, "The server could not send this document.").message
        if (held) setState({ kind: "ready", content: held, note: `${why}: showing the copy saved on this phone.` })
        else setState({ kind: "missing", message: `${why}. Open it once while connected to save it here.` })
        return
      }
      let note: string | undefined
      try {
        const missing = await saveDocumentImages(cache, fresh)
        if (missing > 0) note = `${missing} image${missing === 1 ? "" : "s"} could not be saved.`
      } catch (err) {
        if (isRevoked(err)) {
          if (live) onRevoked()
          return
        }
        note = "Some images could not be saved. Open it again while connected."
      }
      if (!live) return
      setImagesSaved((n) => n + 1)
      if (note) setState({ kind: "ready", content: fresh, note })
    })()
    return () => {
      live = false
    }
  }, [cache, doc.id, at, onSaved, onRevoked])

  const savePlace = useCallback((place: Place) => void cache.putPlace(doc.id, place), [cache, doc.id])
  const sections = state.kind === "ready" ? sectionsOf(state.content) : []

  function goTo(sectionId: string) {
    setContents(false)
    setJump((j) => ({ place: { sectionId, fraction: 0 }, n: (j?.n ?? 0) + 1 }))
  }

  return (
    <article className="flex flex-col gap-4">
      <header className="lum-safe-sticky -mx-6 flex items-center gap-2 border-b border-hairline bg-canvas px-6 pb-2">
        <IconButton label="Back to the library" tooltip={false} onClick={onBack}>
          <ArrowLeft />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-1">{doc.title}</h2>
        {sections.length > 1 && (
          <IconButton label="Contents" tooltip={false} aria-expanded={contents} onClick={() => setContents((c) => !c)}>
            <ListTree />
          </IconButton>
        )}
        <IconButton
          label="New note on this section"
          tooltip={false}
          onClick={() => onNote(null, { documentId: doc.id, sectionId: sectionOnScreen(textRef.current) })}
        >
          <SquarePen />
        </IconButton>
      </header>
      {contents && <Contents sections={sections} onPick={goTo} />}
      {notes.length > 0 && (
        <details className="text-ui text-ink-2">
          <summary>
            {notes.length === 1 ? "1 note" : `${notes.length} notes`} on this document
          </summary>
          <NotesList notes={notes} docs={new Map()} onOpen={(note) => onNote(note, null)} />
        </details>
      )}
      {state.kind === "loading" && <p className="text-caption text-ink-3">Opening...</p>}
      {state.kind === "missing" && <Notice tone="info">{state.message}</Notice>}
      {state.kind === "ready" && state.note && <Notice tone="info">{state.note}</Notice>}
      {state.kind === "ready" && start !== undefined && (
        <div ref={textRef}>
          <SectionFlow
            documentId={doc.id}
            sections={sections}
            imageUrls={imageUrls}
            goto={jump ?? start}
            onPlace={savePlace}
          />
        </div>
      )}
    </article>
  )
}

/** The document's sections by title, to jump to one; works offline from the saved text. */
function Contents({ sections, onPick }: { sections: SectionText[]; onPick: (sectionId: string) => void }) {
  return (
    <nav aria-label="Contents" className="max-h-[60vh] overflow-y-auto border-y border-hairline">
      <ul className="flex flex-col py-1">
        {sections.map((section) => (
          <li key={section.section_id}>
            <Button
              variant="ghost"
              onClick={() => onPick(section.section_id)}
              style={{ paddingLeft: `${Math.max(0, section.level - 1) * 12}px` }}
              className="h-auto w-full justify-start whitespace-normal rounded-none py-2 text-left text-ui text-ink-1"
            >
              {sectionTitle(section)}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** Object URLs for the images the phone holds for a document, revoked when they change. */
function useHeldImages(cache: ReadingCache, documentId: string, revision: number): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    let live = true
    const made: string[] = []
    void cache.images(documentId).then((images) => {
      if (!live) return
      const next = new Map<string, string>()
      for (const image of images) {
        const url = URL.createObjectURL(new Blob([image.bytes], { type: image.type }))
        made.push(url)
        next.set(image.path, url)
      }
      setUrls(next)
    })
    return () => {
      live = false
      for (const url of made) URL.revokeObjectURL(url)
    }
  }, [cache, documentId, revision])
  return urls
}

function ServerFooter({
  pairing,
  unsent,
  onForget,
}: {
  pairing: Pairing
  unsent: number
  onForget: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const host = new URL(pairing.server).host

  async function forget() {
    try {
      await onForget()
    } catch (err) {
      setError(`This phone could not forget the server: ${String(err)}`)
    }
  }

  return (
    <footer className="mt-4 flex flex-col gap-2 text-caption text-ink-3">
      <p>
        Paired with <span className="font-mono">{host}</span>
      </p>
      {!confirming ? (
        <Button size="sm" className="self-start" onClick={() => setConfirming(true)}>
          Forget this server
        </Button>
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-hairline p-3 text-ui text-ink-1">
          <p>
            This phone forgets its token and every document it saved. Your computer still lists it
            until you revoke it in Settings &gt; Devices.
          </p>
          {unsent > 0 && (
            <p>
              {unsent === 1 ? "A note" : `${unsent} notes`} not yet sent stay on this phone, and are sent
              if you pair with this server again.
            </p>
          )}
          <div className="flex gap-2">
            <Button variant="danger" size="sm" onClick={() => void forget()}>
              Forget
            </Button>
            <Button size="sm" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </div>
        </div>
      )}
      {error && <p className="text-negative-fg">{error}</p>}
    </footer>
  )
}
