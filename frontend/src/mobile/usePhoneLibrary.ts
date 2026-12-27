import { useCallback, useEffect, useRef, useState } from "react"

import { detailFromError } from "@/lib/apiClient"

import { type CachedDocument, type OutboxEntry, ReadingCache } from "./cache"
import { discard, drainOutbox, type NoteWrite, notesView, type PhoneNote, queueWrite } from "./outbox"
import { isRevoked, isUnreachable, saveNoteImages, syncLibrary } from "./sync"

export type SyncState = "syncing" | "synced" | "offline" | "revoked" | { error: string }

/** How often an open app asks for the desktop's changes: one small `GET /changes`. */
export const RESYNC_MS = 30_000

type Page = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">

/**
 * Run `sync` when the app comes back on screen and every `everyMs` while it is on screen: the
 * server never pushes, so a change made on the desktop reaches the phone only when it asks.
 */
export function resyncWhileVisible(sync: () => void, page: Page = document, everyMs = RESYNC_MS) {
  const onScreen = () => {
    if (page.visibilityState === "visible") sync()
  }
  const timer = setInterval(onScreen, everyMs)
  page.addEventListener("visibilitychange", onScreen)
  return () => {
    clearInterval(timer)
    page.removeEventListener("visibilitychange", onScreen)
  }
}

/**
 * The paired phone's saved library and notes, kept up to the server: the outbox is sent and
 * the change feed read on open, on return to the app, while it is open, on Retry and after
 * every note written.
 */
export function usePhoneLibrary(server: string) {
  const [cache, setCache] = useState<ReadingCache | null>(null)
  const [docs, setDocs] = useState<CachedDocument[]>([])
  const [saved, setSaved] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState<PhoneNote[]>([])
  const [outbox, setOutbox] = useState<OutboxEntry[]>([])
  const [sync, setSync] = useState<SyncState>("syncing")
  const [notices, setNotices] = useState<string[]>([])
  // Counts the passes that saved note images, so an open note draws ones that arrived.
  const [noteImages, setNoteImages] = useState(0)
  const running = useRef<Promise<void>>(Promise.resolve())
  const queued = useRef(0)
  const isRevokedNow = useRef(false)

  const refresh = useCallback(
    async (c: ReadingCache) => {
      const entries = await c.outbox()
      setDocs(await c.documents())
      setSaved(await c.savedIds())
      setNotes(notesView(await c.notes(), entries, server))
      setOutbox(entries)
    },
    [server],
  )

  const revoked = useCallback(
    async (c: ReadingCache) => {
      isRevokedNow.current = true
      await c.clear()
      setSync("revoked")
      await refresh(c)
    },
    [refresh],
  )

  // One sync at a time: two drains of one outbox would send the same write side by side.
  const runSync = useCallback(
    (c: ReadingCache) => {
      queued.current++
      running.current = running.current.then(async () => {
        // A routine sync from a good state stays quiet; one after a failure shows it is trying.
        setSync((s) => (s === "synced" ? s : "syncing"))
        let synced = false
        try {
          const sent = await drainOutbox(c, server)
          if (sent.notices.length > 0) setNotices((n) => [...n, ...sent.notices])
          await syncLibrary(c, server)
          setSync("synced")
          synced = true
        } catch (err) {
          if (isRevoked(err)) return revoked(c)
          setSync(isUnreachable(err) ? "offline" : { error: detailFromError(err, "Sync failed.").message })
        } finally {
          queued.current--
        }
        await refresh(c)
        if (!synced) return
        // After the list is shown: a first pass fetches every note's images. One the server
        // cannot send is asked for again at the next sync, and a lost one leaves the note's text.
        try {
          if ((await saveNoteImages(c, server)).changed) setNoteImages((n) => n + 1)
        } catch (err) {
          if (isRevoked(err)) return revoked(c)
          if (isUnreachable(err)) setSync("offline")
          // Some may have been saved before it stopped.
          setNoteImages((n) => n + 1)
        }
      })
      return running.current
    },
    [server, refresh, revoked],
  )

  useEffect(() => {
    let live = true
    let opened: ReadingCache | null = null
    void ReadingCache.open()
      .then(async (c) => {
        opened = c
        if (!live) return c.close()
        setCache(c)
        await refresh(c)
        await runSync(c)
      })
      .catch((err: unknown) => {
        if (live) setSync({ error: `This phone's storage could not be opened: ${String(err)}` })
      })
    return () => {
      live = false
      opened?.close()
    }
  }, [refresh, runSync])

  useEffect(() => {
    if (!cache) return
    return resyncWhileVisible(() => {
      if (queued.current === 0 && !isRevokedNow.current) void runSync(cache)
    })
  }, [cache, runSync])

  // Stable, because the reader's fetch effect depends on them.
  const onSaved = useCallback(() => {
    if (cache) void refresh(cache)
  }, [cache, refresh])
  const onRevoked = useCallback(() => {
    if (cache) void revoked(cache)
  }, [cache, revoked])

  async function write(w: NoteWrite) {
    if (!cache) return
    await queueWrite(cache, server, w)
    await refresh(cache)
    if (sync !== "revoked") void runSync(cache)
  }

  async function discardHeld(entry: OutboxEntry) {
    if (!cache) return
    await discard(cache, new Set([entry.noteId]), entry.server)
    await refresh(cache)
  }

  return {
    cache,
    docs,
    saved,
    notes,
    outbox,
    sync,
    notices,
    noteImages,
    clearNotices: () => setNotices([]),
    retry: cache ? () => void runSync(cache) : undefined,
    onSaved,
    onRevoked,
    write,
    discardHeld,
  }
}
