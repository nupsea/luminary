import { ArrowLeft, ListTree, SquarePen, Type } from "lucide-react"
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import { sectionTitle } from "@/components/reader/sectionTitle"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { detailFromError } from "@/lib/apiClient"
import { humanizeTitle } from "@/lib/humanizeTitle"

import { useBack } from "./back"
import type { CachedContent, CachedDocument, ReadingCache, SectionText } from "./cache"
import { takeDraft } from "./draft"
import { useHeldImages } from "./heldImages"
import { LibraryShelf } from "./LibraryShelf"
import { READABLE } from "./keep"
import { type Attachment, HeldNotes, NotesList } from "./Notes"
import { OnThisPhone } from "./OnThisPhone"
import { heldElsewhere, type PhoneNote } from "./outbox"
import { type Place, placeOnScreen } from "./place"
import { type Goto, SectionFlow } from "./SectionFlow"
import type { Pairing } from "./server"
import { StudyHome } from "./Study"
import { isRevoked, isUnknownHere, isUnreachable, saveDocumentImages, saveDocumentText, sectionsOf } from "./sync"
import { TOUCH } from "./touch"
import { TypeSettings } from "./TypeSettings"
import { type SyncState, usePhoneLibrary } from "./usePhoneLibrary"
import { useStudyTab } from "./useStudyTab"

const REVOKED =
  "This phone's pairing was revoked, and the documents it saved are gone. Notes not yet sent stay here. Forget it, then pair again."
const UNKNOWN =
  "The Luminary at this address does not know this phone. Documents saved here still read. Pair again with the right one to keep them in step."
const OFFLINE = "Offline. Documents saved on this phone still read."

// The editor is CodeMirror, about a third of the phone's script; it loads when a note opens, so
// the app's start does not parse it.
const NoteEditor = lazy(() => import("./NoteEditor").then((m) => ({ default: m.NoteEditor })))

type Tab = "documents" | "notes" | "study"
type Editing = { note: PhoneNote | null; attach: Attachment | null; restored?: { title: string; content: string } }

/**
 * The paired phone's library (#454) and notes (#455): the lists follow the server's change feed,
 * a document's text is saved the first time it is opened, or after a sync when it is a favorite
 * or recently opened and the user keeps those (keep.ts), and notes are written to an outbox
 * that is sent whenever the server can be reached.
 */
export function Library({ pairing, onForget }: { pairing: Pairing; onForget: () => Promise<void> }) {
  const lib = usePhoneLibrary(pairing.server)
  const { cache, docs, saved, notes, sync } = lib
  const [tab, setTab] = useState<Tab>("documents")
  const [reading, setReading] = useState<{ doc: CachedDocument; at?: string } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(() => {
    const draft = takeDraft(pairing.server)
    return draft && { note: draft.note, attach: draft.attach, restored: { title: draft.title, content: draft.content } }
  })
  const docsById = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs])
  const study = useStudyTab(lib, pairing.server, docs)
  const canOpen = (doc: CachedDocument) =>
    saved.has(doc.id) || (READABLE.has(doc.stage) && sync !== "offline" && sync !== "unknown")

  /**
   * Forget the pairing; the saved documents go only when asked. Kept, they read until the phone
   * pairs again, and a sync with the same library keeps every one it still lists.
   */
  async function forget(documents: "keep" | "delete") {
    if (cache && documents === "delete") await cache.clear()
    await onForget()
  }

  function open(doc: CachedDocument, at?: string) {
    void lib.opening(doc)
    setReading({ doc, at })
  }

  if (editing && cache) {
    const doc = docsById.get(editing.note?.documentId ?? editing.attach?.documentId ?? "")
    const at = editing.note?.sectionId ?? undefined
    return (
      <Suspense fallback={<div className="fixed inset-0 z-20 bg-canvas" />}>
        <NoteEditor
          cache={cache}
          noteImages={lib.noteImages}
          server={pairing.server}
          note={editing.note}
          attach={editing.attach}
          restored={editing.restored}
          doc={doc}
          onWrite={lib.write}
          onClose={() => setEditing(null)}
          onOpenDocument={
            doc && editing.note && canOpen(doc)
              ? () => {
                  setEditing(null)
                  open(doc, at)
                }
              : undefined
          }
        />
      </Suspense>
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
        onRefused={lib.onRefused}
        onNote={(note, attach) => setEditing({ note, attach })}
      />
    )
  }

  if (study.review) return study.review

  const unsent = notes.filter((n) => n.unsent).length
  const reviewsUnsent = lib.reviews.filter((r) => r.server === pairing.server).length
  return (
    <section className="flex flex-col gap-3">
      {/* Pairing again keeps the saved documents: the next sync keeps every one it still lists. */}
      <SyncLine state={sync} onRetry={lib.retry} onPairAgain={() => void forget("keep")} />
      {sync === "synced" && lib.keeping && (
        <p className="text-caption text-ink-3">
          Saving {lib.keeping.done + 1} of {lib.keeping.total} to keep on this phone...
        </p>
      )}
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
          { value: "study", label: study.reviewsDue > 0 ? `Study (${study.reviewsDue})` : "Study" },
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
      {tab === "study" && (
        <StudyHome {...study.home} unsent={reviewsUnsent} synced={sync === "synced"} />
      )}
      {tab === "documents" && (
        <LibraryShelf
          cache={cache}
          docs={docs}
          saved={saved}
          opened={lib.opened}
          covers={lib.covers}
          empty={sync === "synced"}
          importing={(doc) => !READABLE.has(doc.stage) && doc.stage !== "error"}
          canOpen={canOpen}
          onOpen={open}
          onStar={lib.star}
        />
      )}
      <ServerFooter
        pairing={pairing}
        space={lib.library.name ?? (lib.library.id && lib.library.id !== "default" ? lib.library.id : null)}
        unsent={unsent}
        onForget={forget}
      >
        <OnThisPhone keep={lib.keep} onKeep={lib.chooseKeep} saved={saved.size} held={lib.held} onDropHeld={lib.dropHeld} />
      </ServerFooter>
    </section>
  )
}

function SyncLine({
  state,
  onRetry,
  onPairAgain,
}: {
  state: SyncState
  onRetry?: () => void
  onPairAgain: () => void
}) {
  if (state === "synced") return null
  if (state === "syncing") return <p className="text-caption text-ink-3">Syncing...</p>
  if (state === "revoked") return <Notice tone="negative">{REVOKED}</Notice>
  if (state === "unknown") {
    return (
      <Notice
        tone="caution"
        action={
          <span className="flex gap-2">
            {onRetry && (
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
            <Button size="sm" onClick={onPairAgain}>
              Pair again
            </Button>
          </span>
        }
      >
        {UNKNOWN}
      </Notice>
    )
  }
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

function Reader({
  cache,
  doc,
  at,
  notes,
  onBack,
  onSaved,
  onRefused,
  onNote,
}: {
  cache: ReadingCache
  doc: CachedDocument
  at?: string
  notes: PhoneNote[]
  onBack: () => void
  onSaved: () => void
  /** A refusal of the phone's token, handed to the library: true when it was one. */
  onRefused: (err: unknown) => Promise<boolean>
  onNote: (note: PhoneNote | null, attach: Attachment | null) => void
}) {
  const textRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<ReaderState>({ kind: "loading" })
  // undefined until the saved place is read: the text is drawn from it, not moved to it after.
  const [start, setStart] = useState<Goto | null>()
  const [jump, setJump] = useState<Goto | null>(null)
  const [panel, setPanel] = useState<"contents" | "type" | null>(null)
  // The section being read when the contents opened, marked in them.
  const [readingAt, setReadingAt] = useState<string | null>(null)
  const [imagesSaved, setImagesSaved] = useState(0)
  // Only what is drawn is read from the phone's storage: a book's figures can be 75 MB.
  const [drawnImages, setDrawnImages] = useState<string[]>([])
  const imageUrls = useHeldImages(cache, doc.id, imagesSaved, drawnImages)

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
        // A revoke takes the copy with it and closes the reader; an unknown token leaves both.
        if (isRevoked(err)) return void onRefused(err)
        if (isUnknownHere(err)) void onRefused(err)
        const why = isUnreachable(err)
          ? "Offline"
          : isUnknownHere(err)
            ? "This server does not know this phone"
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
          if (live) void onRefused(err)
          return
        }
        if (isUnknownHere(err)) void onRefused(err)
        note = "Some images could not be saved. Open it again while connected."
      }
      if (!live) return
      setImagesSaved((n) => n + 1)
      if (note) setState({ kind: "ready", content: fresh, note })
    })()
    return () => {
      live = false
    }
  }, [cache, doc.id, at, onSaved, onRefused])

  useBack(onBack)

  const savePlace = useCallback((place: Place) => void cache.putPlace(doc.id, place), [cache, doc.id])
  const sections = state.kind === "ready" ? sectionsOf(state.content) : []

  function show(place: Place) {
    setJump((j) => ({ place, n: (j?.n ?? 0) + 1 }))
  }
  function goTo(sectionId: string) {
    setPanel(null)
    show({ sectionId, fraction: 0 })
  }
  // A new text size reflows every section: the place read before it is shown again after.
  function keepPlace() {
    const place = placeOnScreen(textRef.current)
    if (place) show(place)
  }
  function toggleContents() {
    if (panel !== "contents") setReadingAt(placeOnScreen(textRef.current)?.sectionId ?? null)
    setPanel((p) => (p === "contents" ? null : "contents"))
  }

  return (
    <article className="flex flex-col gap-4">
      {/* The panels open inside the bar that stays on screen: drawn above the text, they opened
          at the top of the document, out of sight to a reader deep in it. */}
      <header className="lum-safe-sticky -mx-6 flex flex-col border-b border-hairline bg-canvas px-6 pb-2">
        <div className="flex items-center gap-2">
          <IconButton label="Back to the library" {...TOUCH} onClick={onBack}>
            <ArrowLeft />
          </IconButton>
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-1">{humanizeTitle(doc.title)}</h2>
          <IconButton
            label="Text size and page"
            {...TOUCH}
            aria-expanded={panel === "type"}
            onClick={() => setPanel((p) => (p === "type" ? null : "type"))}
          >
            <Type />
          </IconButton>
          {sections.length > 1 && (
            <IconButton
              label="Contents"
              {...TOUCH}
              aria-expanded={panel === "contents"}
              onClick={toggleContents}
            >
              <ListTree />
            </IconButton>
          )}
          <IconButton
            label="New note on this section"
            {...TOUCH}
            onClick={() =>
              onNote(null, { documentId: doc.id, sectionId: placeOnScreen(textRef.current)?.sectionId ?? null })
            }
          >
            <SquarePen />
          </IconButton>
        </div>
        {panel === "contents" && <Contents sections={sections} current={readingAt} onPick={goTo} />}
        {panel === "type" && <TypeSettings onBeforeChange={keepPlace} />}
      </header>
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
        <div ref={textRef} className="lum-phone-prose">
          <SectionFlow
            documentId={doc.id}
            sections={sections}
            figures={state.content.figures}
            imageUrls={imageUrls}
            onImagesDrawn={setDrawnImages}
            goto={jump ?? start}
            onPlace={savePlace}
          />
        </div>
      )}
    </article>
  )
}

/**
 * The document's sections by title, to jump to one; works offline from the saved text. It opens
 * at the section being read, marked, so a long book's list does not start from its first page.
 */
function Contents({
  sections,
  current,
  onPick,
}: {
  sections: SectionText[]
  current: string | null
  onPick: (sectionId: string) => void
}) {
  const list = useRef<HTMLElement>(null)
  // Only the list scrolls: scrollIntoView would move the page under the bar as well. Once, at
  // opening: the list does not follow the page while it is open.
  useLayoutEffect(() => {
    const nav = list.current
    const item = nav?.querySelector<HTMLElement>('[aria-current="location"]')
    if (nav && item) nav.scrollTop = item.offsetTop - (nav.clientHeight - item.offsetHeight) / 2
  }, [])
  return (
    <nav ref={list} aria-label="Contents" className="relative mt-2 max-h-[60vh] overflow-y-auto border-t border-hairline">
      <ul className="flex flex-col py-1">
        {sections.map((section) => (
          <li key={section.section_id}>
            <Button
              variant="ghost"
              aria-current={section.section_id === current ? "location" : undefined}
              onClick={() => onPick(section.section_id)}
              style={{ paddingLeft: `${Math.max(0, section.level - 1) * 12}px` }}
              className="h-auto w-full justify-start whitespace-normal rounded-none py-2 text-left text-ui text-ink-1 aria-[current=location]:bg-sunken aria-[current=location]:font-semibold"
            >
              {sectionTitle(section)}
            </Button>
          </li>
        ))}
      </ul>
    </nav>
  )
}

function ServerFooter({
  pairing,
  space,
  unsent,
  onForget,
  children,
}: {
  pairing: Pairing
  /** The space the phone reads, when the server names one other than its default. */
  space: string | null
  unsent: number
  onForget: (documents: "keep" | "delete") => Promise<void>
  children?: ReactNode
}) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const host = new URL(pairing.server).host

  async function forget(documents: "keep" | "delete") {
    try {
      await onForget(documents)
    } catch (err) {
      setError(`This phone could not forget the server: ${String(err)}`)
    }
  }

  return (
    <footer className="mt-4 flex flex-col gap-3 border-t border-hairline pt-4 text-caption text-ink-3">
      {children}
      <p>
        Paired with <span className="font-mono">{host}</span>
        {space && (
          <>
            , space <span className="text-ink-1">{space}</span>
          </>
        )}
      </p>
      {!confirming ? (
        <Button size="sm" className="self-start" onClick={() => setConfirming(true)}>
          Forget this server
        </Button>
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-hairline p-3 text-ui text-ink-1">
          <p>
            This phone forgets its token. Your computer still lists it until you revoke it in
            Settings &gt; Devices. Documents kept here still read, and stay in step once you pair
            with the same library again.
          </p>
          {unsent > 0 && (
            <p>
              {unsent === 1 ? "A note" : `${unsent} notes`} not yet sent stay on this phone, and are sent
              if you pair with this server again.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void forget("keep")}>
              Forget, keep documents
            </Button>
            <Button variant="danger" size="sm" onClick={() => void forget("delete")}>
              Forget and delete documents
            </Button>
            <Button size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <p className="text-negative-fg">{error}</p>}
    </footer>
  )
}
