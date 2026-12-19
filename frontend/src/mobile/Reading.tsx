import { ArrowLeft } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { hasAuthoredHeading } from "@/components/reader/sectionTitle"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { detailFromError } from "@/lib/apiClient"
import { cn } from "@/lib/utils"

import { type CachedContent, type CachedDocument, ReadingCache } from "./cache"
import { withLocalImages } from "./images"
import type { Pairing } from "./server"
import {
  isRevoked,
  isUnreachable,
  saveDocumentImages,
  saveDocumentText,
  sectionsOf,
  syncLibrary,
} from "./sync"

const REVOKED = "This phone's pairing was revoked, and what it saved is gone. Forget it, then pair again."
const OFFLINE = "Offline. Documents you opened before still read."

type SyncState = "syncing" | "synced" | "offline" | "revoked" | { error: string }

/** Stages whose sections exist; anything earlier has nothing to read yet. */
const READABLE = new Set(["complete", "enriching"])

/**
 * The paired phone's library (#454): the list follows the server's change feed, and a document's
 * text is saved the first time it is opened, so it reads again with the network off.
 */
export function Library({ pairing, onForget }: { pairing: Pairing; onForget: () => Promise<void> }) {
  const [cache, setCache] = useState<ReadingCache | null>(null)
  const [docs, setDocs] = useState<CachedDocument[]>([])
  const [saved, setSaved] = useState<Set<string>>(new Set())
  const [sync, setSync] = useState<SyncState>("syncing")
  const [reading, setReading] = useState<CachedDocument | null>(null)

  const refreshList = useCallback(async (c: ReadingCache) => {
    setDocs(await c.documents())
    setSaved(await c.savedIds())
  }, [])

  const revoked = useCallback(
    async (c: ReadingCache) => {
      await c.clear()
      setReading(null)
      setSync("revoked")
      await refreshList(c)
    },
    [refreshList],
  )

  const runSync = useCallback(
    async (c: ReadingCache) => {
      setSync("syncing")
      try {
        await syncLibrary(c, pairing.server)
        setSync("synced")
      } catch (err) {
        if (isRevoked(err)) return revoked(c)
        setSync(isUnreachable(err) ? "offline" : { error: detailFromError(err, "Sync failed.").message })
      }
      await refreshList(c)
    },
    [pairing.server, refreshList, revoked],
  )

  useEffect(() => {
    let live = true
    let opened: ReadingCache | null = null
    void ReadingCache.open()
      .then(async (c) => {
        opened = c
        if (!live) return c.close()
        setCache(c)
        await refreshList(c)
        await runSync(c)
      })
      .catch((err: unknown) => {
        if (live) setSync({ error: `This phone's storage could not be opened: ${String(err)}` })
      })
    return () => {
      live = false
      opened?.close()
    }
  }, [refreshList, runSync])

  // Stable, because the reader's fetch effect depends on them.
  const onSaved = useCallback(() => {
    if (cache) void refreshList(cache)
  }, [cache, refreshList])
  const onRevoked = useCallback(() => {
    if (cache) void revoked(cache)
  }, [cache, revoked])

  async function forget() {
    if (cache) await cache.clear()
    await onForget()
  }

  if (reading && cache) {
    return (
      <Reader
        cache={cache}
        doc={reading}
        onBack={() => setReading(null)}
        onSaved={onSaved}
        onRevoked={onRevoked}
      />
    )
  }

  return (
    <section className="flex flex-col gap-3">
      <SyncLine state={sync} onRetry={cache ? () => void runSync(cache) : undefined} />
      {docs.length === 0 && sync === "synced" && (
        <p className="text-ui text-ink-2">Nothing in this library yet. Add documents on your computer.</p>
      )}
      <ul className={cn("flex flex-col divide-y divide-hairline", docs.length > 0 && "border-y border-hairline")}>
        {docs.map((doc) => {
          const isSaved = saved.has(doc.id)
          const canOpen = isSaved || (READABLE.has(doc.stage) && sync !== "offline")
          return (
            <li key={doc.id}>
              <Button
                variant="ghost"
                disabled={!canOpen}
                onClick={() => setReading(doc)}
                className="h-auto w-full flex-col items-start gap-0.5 whitespace-normal rounded-none px-0 py-3 text-left"
              >
                <span className="text-body text-ink-1">{doc.title}</span>
                <span className="text-caption text-ink-3">
                  {doc.kind}
                  {isSaved && " · on this phone"}
                  {!READABLE.has(doc.stage) && doc.stage !== "error" && " · importing"}
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
      <ServerFooter pairing={pairing} onForget={forget} />
    </section>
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

function Reader({
  cache,
  doc,
  onBack,
  onSaved,
  onRevoked,
}: {
  cache: ReadingCache
  doc: CachedDocument
  onBack: () => void
  onSaved: () => void
  onRevoked: () => void
}) {
  const [state, setState] = useState<ReaderState>({ kind: "loading" })
  const [imagesSaved, setImagesSaved] = useState(0)
  const imageUrls = useHeldImages(cache, doc.id, imagesSaved)

  useEffect(() => {
    let live = true
    void (async () => {
      const held = await cache.content(doc.id)
      if (!live) return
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
  }, [cache, doc.id, onSaved, onRevoked])

  return (
    <article className="flex flex-col gap-4">
      <header className="flex items-center gap-2">
        <IconButton label="Back to the library" tooltip={false} onClick={onBack}>
          <ArrowLeft />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-1">{doc.title}</h2>
      </header>
      {state.kind === "loading" && <p className="text-caption text-ink-3">Opening...</p>}
      {state.kind === "missing" && <Notice tone="info">{state.message}</Notice>}
      {state.kind === "ready" && (
        <>
          {state.note && <Notice tone="info">{state.note}</Notice>}
          {sectionsOf(state.content).map((section) => (
            <section key={section.section_id} className="flex flex-col gap-2">
              {hasAuthoredHeading(section) && (
                <h3 className={cn("font-semibold text-ink-1", section.level <= 1 ? "text-h3" : "text-title")}>
                  {section.heading}
                </h3>
              )}
              <MarkdownRenderer documentId={doc.id} bracketMath={false}>
                {withLocalImages(section.content, doc.id, imageUrls)}
              </MarkdownRenderer>
            </section>
          ))}
        </>
      )}
    </article>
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

function ServerFooter({ pairing, onForget }: { pairing: Pairing; onForget: () => Promise<void> }) {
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
