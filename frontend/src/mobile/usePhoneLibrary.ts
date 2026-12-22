import { useCallback, useEffect, useRef, useState } from "react"

import { detailFromError } from "@/lib/apiClient"

import { type CachedDocument, type OutboxEntry, ReadingCache } from "./cache"
import { discard, drainOutbox, type NoteWrite, notesView, type PhoneNote, queueWrite } from "./outbox"
import { isRevoked, isUnreachable, syncLibrary } from "./sync"

export type SyncState = "syncing" | "synced" | "offline" | "revoked" | { error: string }

/**
 * The paired phone's saved library and notes, kept up to the server: the outbox is sent and
 * the change feed read on open, on Retry and after every note written.
 */
export function usePhoneLibrary(server: string) {
  const [cache, setCache] = useState<ReadingCache | null>(null)
  const [docs, setDocs] = useState<CachedDocument[]>([])
  const [saved, setSaved] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState<PhoneNote[]>([])
  const [outbox, setOutbox] = useState<OutboxEntry[]>([])
  const [sync, setSync] = useState<SyncState>("syncing")
  const [notices, setNotices] = useState<string[]>([])
  const running = useRef<Promise<void>>(Promise.resolve())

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
      await c.clear()
      setSync("revoked")
      await refresh(c)
    },
    [refresh],
  )

  // One sync at a time: two drains of one outbox would send the same write side by side.
  const runSync = useCallback(
    (c: ReadingCache) => {
      running.current = running.current.then(async () => {
        setSync("syncing")
        try {
          const sent = await drainOutbox(c, server)
          if (sent.notices.length > 0) setNotices((n) => [...n, ...sent.notices])
          await syncLibrary(c, server)
          setSync("synced")
        } catch (err) {
          if (isRevoked(err)) return revoked(c)
          setSync(isUnreachable(err) ? "offline" : { error: detailFromError(err, "Sync failed.").message })
        }
        await refresh(c)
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
    clearNotices: () => setNotices([]),
    retry: cache ? () => void runSync(cache) : undefined,
    onSaved,
    onRevoked,
    write,
    discardHeld,
  }
}
