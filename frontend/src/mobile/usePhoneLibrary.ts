import { useCallback, useEffect, useRef, useState } from "react"

import { detailFromError } from "@/lib/apiClient"

import {
  type CachedCard,
  type CachedDocument,
  type CardRating,
  type HeldDocument,
  type OutboxEntry,
  ReadingCache,
  type ReviewEntry,
  type ShelfCards,
} from "./cache"
import { type Keeping, type KeepChoices, keepOnPhone, keptDocuments, loadKeep, storeKeep } from "./keep"
import { discard, drainOutbox, type NoteWrite, notesView, type PhoneNote, queueWrite } from "./outbox"
import { CARDS_EVERY_MS, queueReview, saveShelf, saveStudy, sendReviews } from "./reviews"
import {
  arrangeShelves,
  keepChoices,
  loadChoices,
  type Shelf,
  shelfKey,
  type StudyChoices,
  withHidden,
  withStudied,
} from "./studyShelves"
import {
  isOlderServer,
  isRevoked,
  isUnknownHere,
  isUnreachable,
  saveCovers,
  saveNoteImages,
  setFavorite,
  type Synced,
  syncLibrary,
} from "./sync"

/**
 * `unknown`: the server at the paired address does not know this phone's token (another
 * Luminary answers there, or its library was replaced). Unlike `revoked`, the saved copy stays.
 */
export type SyncState = "syncing" | "synced" | "offline" | "revoked" | "unknown" | { error: string }

/**
 * What a failed request asks of the saved copy: `delete` for a revoke, `keep` for a server that
 * does not know this phone (either way the phone stops asking until paired again), null for any
 * other failure. The one place the phone decides to delete what it saved (I-93).
 */
export function onRefusal(err: unknown): "delete" | "keep" | null {
  if (isRevoked(err)) return "delete"
  if (isUnknownHere(err)) return "keep"
  return null
}

/** How often an open app asks for the desktop's changes: one small `GET /changes`. */
export const RESYNC_MS = 30_000

type Page = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">
type Net = Pick<Window, "addEventListener" | "removeEventListener">

/**
 * Run `sync` when the app comes back on screen, when the phone's network returns, and every
 * `everyMs` while it is on screen: the server never pushes, so a change made on the desktop
 * reaches the phone only when it asks. A webview runs nothing while the app is closed.
 */
export function resyncWhileVisible(
  sync: () => void,
  page: Page = document,
  everyMs = RESYNC_MS,
  net: Net | undefined = typeof window === "undefined" ? undefined : window,
) {
  const onScreen = () => {
    if (page.visibilityState === "visible") sync()
  }
  const timer = setInterval(onScreen, everyMs)
  page.addEventListener("visibilitychange", onScreen)
  net?.addEventListener("online", onScreen)
  return () => {
    clearInterval(timer)
    page.removeEventListener("visibilitychange", onScreen)
    net?.removeEventListener("online", onScreen)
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
  // Counts the passes that saved covers, so the tiles draw ones that arrived.
  const [covers, setCovers] = useState(0)
  const [opened, setOpened] = useState<Map<string, string>>(new Map())
  const [shelves, setShelves] = useState<Shelf[]>([])
  const [shelfCards, setShelfCards] = useState<Map<string, { saved: ShelfCards; cards: CachedCard[] }>>(new Map())
  const [choices, setChoices] = useState<StudyChoices>(loadChoices)
  const choicesNow = useRef(choices)
  const [reviews, setReviews] = useState<ReviewEntry[]>([])
  const [held, setHeld] = useState<HeldDocument[]>([])
  const [library, setLibrary] = useState<{ id?: string; name?: string | null }>({})
  const [keep, setKeep] = useState<KeepChoices>(loadKeep)
  const keepNow = useRef(keep)
  const [keeping, setKeeping] = useState<Keeping | null>(null)
  const keepRunning = useRef(false)
  const keepWaiting = useRef<Synced | null>(null)
  const running = useRef<Promise<void>>(Promise.resolve())
  const queued = useRef(0)
  const isRevokedNow = useRef(false)
  const cardsAt = useRef(0)
  // A sitting open on the Study tab: its reviews are sent as made, under one session.
  const inSitting = useRef(false)

  const refresh = useCallback(
    async (c: ReadingCache) => {
      const entries = await c.outbox()
      setDocs(await c.documents())
      // A copy held for another library is on the phone but not in this one's list.
      const away = await c.heldDocuments()
      const heldIds = new Set(away.map((h) => h.doc.id))
      setHeld(away)
      setSaved(new Set([...(await c.savedIds())].filter((id) => !heldIds.has(id))))
      const cursor = await c.cursor()
      setLibrary(cursor?.server === server ? { id: cursor.library, name: cursor.libraryName } : {})
      setNotes(notesView(await c.notes(), entries, server))
      setOutbox(entries)
      setOpened(await c.openedTimes())
      const listed = await c.studyShelves<Shelf>()
      // Another server's shelves mean nothing here: they wait for this one's.
      setShelves(listed?.server === server ? listed.shelves : [])
      setShelfCards(await c.shelfCards())
      setReviews(await c.reviews())
    },
    [server],
  )

  const revoked = useCallback(
    async (c: ReadingCache) => {
      isRevokedNow.current = true
      c.seal()
      await c.clear()
      setSync("revoked")
      await refresh(c)
    },
    [refresh],
  )

  /**
   * A refusal of this phone's token, handled: a revoke deletes the copy, a server that does not
   * know the token leaves it. Either way the phone stops asking until it is paired again.
   * False for any other error.
   */
  const refused = useCallback(
    async (c: ReadingCache, err: unknown): Promise<boolean> => {
      const action = onRefusal(err)
      if (action === "delete") await revoked(c)
      if (action === "keep") {
        isRevokedNow.current = true
        setSync("unknown")
      }
      return action !== null
    },
    [revoked],
  )

  /**
   * Save the kept documents a sync may have changed, one pass at a time. A sync that ends while
   * a pass runs is folded into the next, so no change it named is missed.
   */
  const keepAfter = useCallback(
    (c: ReadingCache, synced: Synced) => {
      const fold = (a: Synced | null, b: Synced): Synced =>
        a ? { whole: a.whole || b.whole, changed: new Set([...a.changed, ...b.changed]) } : b
      keepWaiting.current = fold(keepWaiting.current, synced)
      if (keepRunning.current) return
      keepRunning.current = true
      void (async () => {
        let pass: Synced | null = null
        try {
          for (pass = keepWaiting.current; pass; pass = keepWaiting.current) {
            keepWaiting.current = null
            const kept = keptDocuments(await c.documents(), await c.openedTimes(), keepNow.current)
            if ((await keepOnPhone(c, kept, pass, setKeeping)) > 0) await refresh(c)
          }
        } catch (err) {
          await refresh(c)
          if (isUnreachable(err)) {
            // Left for the next sync to resume; that sync reports the lost connection itself.
            if (pass) keepWaiting.current = fold(keepWaiting.current, pass)
          } else {
            keepWaiting.current = null
            await refused(c, err)
          }
        } finally {
          keepRunning.current = false
        }
        // A store closed under a pass (the app leaving this pairing) ends it with nothing to say.
      })().catch(() => {})
    },
    [refresh, refused],
  )

  // One sync at a time: two drains of one outbox would send the same write side by side.
  const runSync = useCallback(
    (c: ReadingCache) => {
      queued.current++
      running.current = running.current.then(async () => {
        // A routine sync from a good state stays quiet; one after a failure shows it is trying.
        setSync((s) => (s === "synced" ? s : "syncing"))
        let synced: Synced | null = null
        try {
          const sent = await drainOutbox(c, server)
          const reviewed = await sendReviews(c, server, { end: !inSitting.current })
          const told = [...sent.notices, ...reviewed.notices]
          if (told.length > 0) setNotices((n) => [...new Set([...n, ...told])])
          synced = await syncLibrary(c, server)
          // A Retry that found the right server again at the address resumes the routine syncs.
          isRevokedNow.current = false
          setSync("synced")
        } catch (err) {
          if (await refused(c, err)) return
          setSync(isUnreachable(err) ? "offline" : { error: detailFromError(err, "Sync failed.").message })
        } finally {
          queued.current--
        }
        if (synced && Date.now() - cardsAt.current >= CARDS_EVERY_MS) {
          // The cards due now, after the phone's reviews reached the server: a card reviewed
          // here comes back only when the server has it due again.
          try {
            const starred = new Set((await c.documents()).filter((d) => d.favorite).map((d) => d.id))
            await saveStudy(c, server, (all) => arrangeShelves(all, choicesNow.current, starred).shown)
            cardsAt.current = Date.now()
          } catch (err) {
            if (await refused(c, err)) return
            if (isUnreachable(err)) setSync("offline")
            // Otherwise the cards saved before stay, to review offline.
          }
        }
        await refresh(c)
        if (!synced) return
        // After the list is shown: a first pass fetches every note's images. One the server
        // cannot send is asked for again at the next sync, and a lost one leaves the note's text.
        try {
          if ((await saveNoteImages(c, server)).changed) setNoteImages((n) => n + 1)
        } catch (err) {
          if (await refused(c, err)) return
          // Some may have been saved before it stopped.
          setNoteImages((n) => n + 1)
          if (isUnreachable(err)) return setSync("offline")
        }
        // A tile without its cover draws one of its own meanwhile.
        try {
          if (await saveCovers(c, await c.documents())) setCovers((n) => n + 1)
        } catch (err) {
          if (await refused(c, err)) return
          setCovers((n) => n + 1)
          if (isUnreachable(err)) return setSync("offline")
        }
        // Beside the syncs rather than in their queue: a long book's images would hold back
        // every note written meanwhile.
        keepAfter(c, synced)
      })
      return running.current
    },
    [server, refresh, refused, keepAfter],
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
  /** A refusal met while reading; true when it was one, so the reader shows the saved copy. */
  const onRefused = useCallback(
    async (err: unknown): Promise<boolean> => (cache ? refused(cache, err) : false),
    [cache, refused],
  )
  // Nothing is sent while the server refuses this phone: it would only be refused again.
  const paired = sync !== "revoked" && sync !== "unknown"

  async function write(w: NoteWrite) {
    if (!cache) return
    await queueWrite(cache, server, w)
    await refresh(cache)
    if (paired) void runSync(cache)
  }

  /** Keep a review on the phone, then send it if the server can be reached. */
  async function review(cardId: string, rating: CardRating) {
    if (!cache) return
    await queueReview(cache, server, cardId, rating)
    setReviews(await cache.reviews())
    if (paired) void runSync(cache)
  }

  function choose(next: StudyChoices) {
    choicesNow.current = next
    keepChoices(next)
    setChoices(next)
  }

  /** A sitting opens or closes; closing sends what is left and ends its session. */
  function sitting(open: boolean) {
    inSitting.current = open
    if (!open && cache && paired) void runSync(cache)
  }

  /** Leave a shelf out of the phone's list, or bring it back; kept on this phone only. */
  function hideShelf(shelf: Shelf, hidden: boolean) {
    choose(withHidden(choicesNow.current, shelfKey(shelf), hidden))
  }

  /**
   * A shelf's cards to study: the saved ones, or, for a shelf not saved yet, the server's,
   * saved as they arrive. Says why when there are none to give.
   */
  async function openShelf(shelf: Shelf): Promise<{ cards: CachedCard[] } | { notice: string }> {
    if (!cache) return { notice: "This phone's storage is still opening." }
    const key = shelfKey(shelf)
    if (!shelfCards.has(key)) {
      try {
        await saveShelf(cache, shelf)
      } catch (err) {
        if (await refused(cache, err)) return { notice: "This phone is no longer paired with this server." }
        if (isUnreachable(err)) {
          return { notice: "This shelf's cards are not on the phone yet. Connect once to save them." }
        }
        return { notice: detailFromError(err, "The cards could not be fetched.").message }
      }
    }
    const saved = await cache.shelfCards()
    setShelfCards(saved)
    choose(withStudied(choicesNow.current, key))
    return { cards: saved.get(key)?.cards ?? [] }
  }

  async function opening(doc: CachedDocument) {
    if (!cache) return
    await cache.markOpened(doc.id)
    setOpened(await cache.openedTimes())
  }

  /** Star or unstar; refused offline, as the server keeps favorites. */
  async function star(doc: CachedDocument, favorite: boolean): Promise<string | null> {
    if (!cache) return null
    try {
      await setFavorite(cache, doc, favorite)
    } catch (err) {
      if (await refused(cache, err)) return null
      if (isUnreachable(err)) return "Offline: a favorite is kept on your computer, so starring needs a connection."
      if (isOlderServer(err)) return "Update Luminary on your computer to star documents from this phone."
      return detailFromError(err, "The favorite could not be saved.").message
    }
    setDocs(await cache.documents())
    return null
  }

  async function discardHeld(entry: OutboxEntry) {
    if (!cache) return
    await discard(cache, new Set([entry.noteId]), entry.server)
    await refresh(cache)
  }

  /** Keep favorites or recently opened documents on the phone, or stop; a new choice is saved at once. */
  function chooseKeep(next: KeepChoices) {
    keepNow.current = next
    storeKeep(next)
    setKeep(next)
    // Nothing is deleted when a choice is turned off: what was saved stays until its library drops it.
    if (cache && paired && sync === "synced") keepAfter(cache, { whole: false, changed: new Set() })
  }

  /** Delete the copies held for libraries this phone does not sync with now. */
  async function dropHeld() {
    if (!cache) return
    await cache.dropHeld()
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
    covers,
    opened,
    shelves,
    shelfCards,
    choices,
    reviews,
    review,
    hideShelf,
    openShelf,
    sitting,
    opening,
    star,
    clearNotices: () => setNotices([]),
    retry: cache ? () => void runSync(cache) : undefined,
    onSaved,
    onRefused,
    write,
    discardHeld,
    held,
    dropHeld,
    library,
    keep,
    chooseKeep,
    keeping,
  }
}
