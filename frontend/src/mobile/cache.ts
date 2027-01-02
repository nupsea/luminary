/** What the phone keeps to read and write without a network (#454, #455): IndexedDB in the app's webview. */

import type { DocumentFigure } from "@/lib/sectionFigures"

import type { Place } from "./place"

export interface CachedDocument {
  id: string
  title: string
  kind: string
  format: string
  stage: string
  wordCount: number
  createdAt: string
  /** Starred, here or on the computer; absent in a row saved before favorites were kept. */
  favorite?: boolean
  pageCount?: number
}

/**
 * A document's cover as the server drew it, or `bytes: null` when it has none. `stage` is the
 * document's when it was asked: one still importing may have a cover once it is done.
 */
export interface CachedCover {
  documentId: string
  stage: string
  type: string
  bytes: ArrayBuffer | null
}

export interface SectionText {
  section_id: string
  heading: string
  level: number
  section_order: number
  content: string
  content_source: string
  truncated: boolean
  /** A paginated document's pages, which place its figures (sectionFigures.ts). */
  page_start?: number | null
  page_end?: number | null
}

/** One window of GET /sections/{id}/content as stored, with the ETag that revalidates it. */
export interface ContentPage {
  offset: number
  etag: string | null
  total: number
  /** The import the window is of (sections' ids hashed); absent where the server did not say. */
  revision?: string
  items: SectionText[]
}

export interface CachedContent {
  documentId: string
  pages: ContentPage[]
  /** The figures drawn under its sections; absent in a copy saved before they were kept. */
  figures?: DocumentFigure[]
  savedAt: string
}

/** An image a document's text names, kept as bytes: older WebKit cannot store a Blob in IndexedDB. */
export interface CachedImage {
  documentId: string
  path: string
  type: string
  bytes: ArrayBuffer
}

export interface CachedNote {
  id: string
  documentId: string | null
  sectionId: string | null
  title: string | null
  content: string
  rev: number
  createdAt: string
  updatedAt: string
}

/** What a note write sends: the text, and for a new note what it is attached to. */
export interface NoteDraft {
  content: string
  title: string | null
  documentId: string | null
  sectionId: string | null
}

/**
 * A note write not yet accepted by the server it was made for (#455). `noteId` is the server's
 * id, or a `local:` one until its create is accepted. `attempted` marks a write that may have
 * reached the server, so its body and key never change again: a retry must be the same request.
 */
export interface OutboxEntry {
  seq?: number
  server: string
  key: string
  op: "create" | "update" | "delete"
  noteId: string
  baseRev: number | null
  draft: NoteDraft | null
  attempted: boolean
  queuedAt: string
  /** The server refused it outright; held for the user, never retried on its own. */
  error: string | null
}

/** A card the server had due when the phone last synced (#458), with what a review shows. */
export interface CachedCard {
  id: string
  question: string
  answer: string
  /** A cloze card's text with its `{{term}}` blanks; null for a question and answer. */
  clozeText: string | null
  documentId: string | null
  sectionHeading: string | null
  /** Never reviewed: the server had it as a new card, not a review due. */
  isNew: boolean
}

/**
 * One Study shelf's cards as last saved, in the server's order: due reviews, then new cards.
 * `due` and `new` are the shelf's counts then, which the phone lowers as cards are reviewed.
 */
export interface ShelfCards {
  shelf: string
  cardIds: string[]
  /** The saved cards that were new, so a sent one is still counted as new, not as a review. */
  newIds: string[]
  due: number
  new: number
  savedAt: string
}

/** The server's Study shelves at the last sync, which the phone lists offline. */
export interface SavedShelves<T> {
  server: string
  shelves: T[]
  savedAt: string
}

export type CardRating = "again" | "hard" | "good" | "easy"

/**
 * A review made on the phone and not yet accepted by the server it was made for (#458). Once
 * `attempted`, its request never changes again, so a retry is the same request under the same
 * key. `sessionId` is the study session the server filed it under; null until one is asked for.
 */
export interface ReviewEntry {
  seq?: number
  server: string
  key: string
  cardId: string
  rating: CardRating
  reviewedAt: string
  sessionId: string | null
  attempted: boolean
}

/** One sync's worth of changes, written with its cursor in one transaction. */
export interface FeedDelta {
  documents: CachedDocument[]
  documentDeletes: Iterable<string>
  notes: CachedNote[]
  noteDeletes: Iterable<string>
}

/** Where the change feed left off, and for which server: another server's cursor means nothing. */
export interface Cursor {
  server: string
  /** The library's database: every library has its own, and a restored one a new one. */
  epoch: string
  next: number
  /** The space the feed is of, as the server named it; absent from a server before 0.24.1. */
  library?: string
  libraryName?: string | null
}

/**
 * A saved document of a library the phone no longer syncs with, kept with its text, images and
 * place rather than deleted, so pairing with that library again reads it at once. `epoch` is the
 * library's: its next whole listing deletes the ones it no longer has.
 */
export interface HeldDocument {
  epoch: string
  doc: CachedDocument
  heldAt: string
}

/** How long a copy of another library is held before it is deleted; as long as tombstones live. */
export const HELD_FOR_MS = 180 * 24 * 60 * 60_000

/**
 * Whether a whole listing under *next* is of another library than the one the phone held under
 * *before*. Another database (epoch) alone is not: a library restored on its computer gets a new
 * one, and what the restore left out is gone. Another database reached at another address or
 * under another space is: the copies it does not list belong to the library left, not to it.
 */
function leavesLibrary(before: Cursor | null, next: Cursor): boolean {
  if (!before || before.epoch === next.epoch) return false
  return before.server !== next.server || before.library !== next.library
}

const DB_NAME = "luminary-reading"
const DOCUMENTS = "documents"
const CONTENT = "content"
const IMAGES = "images"
const COVERS = "covers"
const NOTES = "notes"
const OUTBOX = "outbox"
const CARDS = "cards"
const SHELF_CARDS = "shelfCards"
const REVIEWS = "reviews"
const META = "meta"
const CURSOR_KEY = "cursor"
/** Everything copied from the server. The outboxes are the user's own work and are not in it. */
const SYNCED = [DOCUMENTS, CONTENT, IMAGES, COVERS, NOTES, CARDS, SHELF_CARDS, META]
const STORES = [...SYNCED, OUTBOX, REVIEWS]
/**
 * The store's version. A version only ever adds stores (and may drop the feed cursor, so the
 * next sync lists the library whole); it never removes or reshapes one holding the user's own
 * work, so an older build can still open a newer store.
 */
const VERSION = 6

/** Where the reader left a document (#656): kept with the cursor, so it goes when the copy does. */
const placeKey = (documentId: string) => `place:${documentId}`
/** When this phone last opened a document, for the library's Recently opened row. */
const OPENED = "opened:"
const openedKey = (documentId: string) => `${OPENED}${documentId}`
const HELD = "held:"
const heldKey = (documentId: string) => `${HELD}${documentId}`
const HELD_RANGE = () => IDBKeyRange.bound(HELD, `${HELD}\uffff`)
/** The study session a server is filing this phone's reviews under, until it is ended. */
const reviewSessionKey = (server: string) => `review-session:${server}`
/** The Study shelves as the server last listed them. */
const SHELVES_KEY = "study-shelves"

/** Every image key of one document: keys are [documentId, path]. */
function imagesOf(documentId: string): IDBKeyRange {
  return IDBKeyRange.bound([documentId], [documentId, []])
}

/**
 * Ask that this store be kept when the phone runs short of space. Without it WebKit may evict
 * the saved library as "best effort" data. Granted or not, it changes nothing else, so it is
 * never waited on, and a webview without the API is left as it was.
 */
function askToPersist(): void {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage
  if (typeof storage?.persist !== "function") return
  void storage.persist().catch(() => false)
}

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error("The cache write was aborted."))
  })
}

export class ReadingCache {
  private readonly db: IDBDatabase
  private sealed = false

  private constructor(db: IDBDatabase) {
    this.db = db
  }

  /**
   * Refuse every later write of what the server sent, for as long as this store is open. A
   * revoke deletes the copy while a save may still be running (the reader's, or the pass that
   * keeps favorites): sealed first, nothing it fetched before the revoke lands after the delete.
   * Pairing again opens the store anew.
   */
  seal(): void {
    this.sealed = true
  }

  /**
   * Open the phone's store, upgrading it to VERSION. A store made by a newer build (an older
   * build installed over it, as a TestFlight tester may) is opened as it is: every version only
   * adds stores, so the ones this build reads are there, and refusing it would leave the phone
   * unable to read anything it saved.
   */
  static async open(): Promise<ReadingCache> {
    askToPersist()
    try {
      return await ReadingCache.openAt(VERSION)
    } catch (err) {
      if (!(err instanceof DOMException) || err.name !== "VersionError") throw err
      const cache = new ReadingCache(await settle(indexedDB.open(DB_NAME)))
      const missing = STORES.filter((name) => !cache.db.objectStoreNames.contains(name))
      if (missing.length === 0) return cache
      cache.close()
      throw new Error(`This phone's storage was made by another version and lacks ${missing.join(", ")}.`)
    }
  }

  private static async openAt(version: number): Promise<ReadingCache> {
    const request = indexedDB.open(DB_NAME, version)
    request.onupgradeneeded = (event) => {
      const db = request.result
      if (event.oldVersion < 1) {
        db.createObjectStore(DOCUMENTS, { keyPath: "id" })
        db.createObjectStore(CONTENT, { keyPath: "documentId" })
        db.createObjectStore(META)
      }
      if (event.oldVersion < 2) db.createObjectStore(IMAGES, { keyPath: ["documentId", "path"] })
      if (event.oldVersion < 3) {
        db.createObjectStore(NOTES, { keyPath: "id" })
        db.createObjectStore(OUTBOX, { keyPath: "seq", autoIncrement: true })
        // Earlier versions passed note changes by, so the next sync lists the library whole.
        if (event.oldVersion >= 1) request.transaction!.objectStore(META).delete(CURSOR_KEY)
      }
      if (event.oldVersion < 4) {
        db.createObjectStore(COVERS, { keyPath: "documentId" })
        // Rows saved before lack the favorite and page count, which a change never resends.
        if (event.oldVersion >= 1) request.transaction!.objectStore(META).delete(CURSOR_KEY)
      }
      if (event.oldVersion < 5) {
        db.createObjectStore(CARDS, { keyPath: "id" })
        db.createObjectStore(REVIEWS, { keyPath: "seq", autoIncrement: true })
      }
      if (event.oldVersion < 6) {
        db.createObjectStore(SHELF_CARDS, { keyPath: "shelf" })
        // Version 5 saved one whole-library list, which no shelf holds: it is copied again.
        if (event.oldVersion >= 5) request.transaction!.objectStore(CARDS).clear()
      }
    }
    return new ReadingCache(await settle(request))
  }

  close(): void {
    this.db.close()
  }

  async cursor(): Promise<Cursor | null> {
    const tx = this.db.transaction(META, "readonly")
    return ((await settle(tx.objectStore(META).get(CURSOR_KEY))) as Cursor | undefined) ?? null
  }

  async documents(): Promise<CachedDocument[]> {
    const tx = this.db.transaction(DOCUMENTS, "readonly")
    const docs = (await settle(tx.objectStore(DOCUMENTS).getAll())) as CachedDocument[]
    return docs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** One document as the server last sent it, changed here: a star set before the feed says so. */
  async putDocument(doc: CachedDocument): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(DOCUMENTS, "readwrite")
    tx.objectStore(DOCUMENTS).put(doc)
    await committed(tx)
  }

  /** Every cover held, without its bytes' meaning: what a sync need not ask for again. */
  async coverStages(): Promise<Map<string, string>> {
    const tx = this.db.transaction(COVERS, "readonly")
    const all = (await settle(tx.objectStore(COVERS).getAll())) as CachedCover[]
    return new Map(all.map((c) => [c.documentId, c.stage]))
  }

  async covers(documentIds: Iterable<string>): Promise<CachedCover[]> {
    const tx = this.db.transaction(COVERS, "readonly")
    const store = tx.objectStore(COVERS)
    const found = await Promise.all([...documentIds].map((id) => settle(store.get(id))))
    return found.filter((c): c is CachedCover => c !== undefined)
  }

  async putCover(cover: CachedCover): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(COVERS, "readwrite")
    tx.objectStore(COVERS).put(cover)
    await committed(tx)
  }

  async markOpened(documentId: string, at = new Date().toISOString()): Promise<void> {
    const tx = this.db.transaction(META, "readwrite")
    tx.objectStore(META).put(at, openedKey(documentId))
    await committed(tx)
  }

  /** When each document was last opened on this phone, by id. */
  async openedTimes(): Promise<Map<string, string>> {
    const tx = this.db.transaction(META, "readonly")
    const store = tx.objectStore(META)
    const range = IDBKeyRange.bound(OPENED, `${OPENED}\uffff`)
    const [keys, values] = await Promise.all([settle(store.getAllKeys(range)), settle(store.getAll(range))])
    return new Map(keys.map((key, i) => [String(key).slice(OPENED.length), values[i] as string]))
  }

  /** Ids of the documents whose text is on the phone. */
  async savedIds(): Promise<Set<string>> {
    const tx = this.db.transaction(CONTENT, "readonly")
    return new Set((await settle(tx.objectStore(CONTENT).getAllKeys())) as string[])
  }

  async content(documentId: string): Promise<CachedContent | null> {
    const tx = this.db.transaction(CONTENT, "readonly")
    return ((await settle(tx.objectStore(CONTENT).get(documentId))) as CachedContent | undefined) ?? null
  }

  async putContent(content: CachedContent): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(CONTENT, "readwrite")
    tx.objectStore(CONTENT).put(content)
    await committed(tx)
  }

  async place(documentId: string): Promise<Place | null> {
    const tx = this.db.transaction(META, "readonly")
    return ((await settle(tx.objectStore(META).get(placeKey(documentId)))) as Place | undefined) ?? null
  }

  async putPlace(documentId: string, place: Place): Promise<void> {
    const tx = this.db.transaction(META, "readwrite")
    tx.objectStore(META).put(place, placeKey(documentId))
    await committed(tx)
  }

  /** Every image held for *documentId*, or only those at *paths*: a note needs a few of hundreds. */
  async images(documentId: string, paths?: Iterable<string>): Promise<CachedImage[]> {
    const tx = this.db.transaction(IMAGES, "readonly")
    const store = tx.objectStore(IMAGES)
    if (!paths) return (await settle(store.getAll(imagesOf(documentId)))) as CachedImage[]
    const found = await Promise.all([...paths].map((path) => settle(store.get([documentId, path]))))
    return found.filter((image): image is CachedImage => image !== undefined)
  }

  async imagePaths(documentId: string): Promise<Set<string>> {
    const tx = this.db.transaction(IMAGES, "readonly")
    const keys = (await settle(tx.objectStore(IMAGES).getAllKeys(imagesOf(documentId)))) as [string, string][]
    return new Set(keys.map(([, path]) => path))
  }

  async putImage(image: CachedImage): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(IMAGES, "readwrite")
    tx.objectStore(IMAGES).put(image)
    await committed(tx)
  }

  async dropImages(documentId: string, paths: Iterable<string>): Promise<void> {
    const tx = this.db.transaction(IMAGES, "readwrite")
    for (const path of paths) tx.objectStore(IMAGES).delete([documentId, path])
    await committed(tx)
  }

  /** A feed delta and its cursor in one transaction, so a crash never skips or replays half. */
  async applyChanges(delta: FeedDelta, cursor: Cursor): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(SYNCED, "readwrite")
    for (const doc of delta.documents) tx.objectStore(DOCUMENTS).put(doc)
    for (const id of delta.documentDeletes) {
      tx.objectStore(DOCUMENTS).delete(id)
      tx.objectStore(CONTENT).delete(id)
      tx.objectStore(IMAGES).delete(imagesOf(id))
      tx.objectStore(COVERS).delete(id)
      tx.objectStore(META).delete(placeKey(id))
      tx.objectStore(META).delete(openedKey(id))
    }
    for (const note of delta.notes) tx.objectStore(NOTES).put(note)
    for (const id of delta.noteDeletes) tx.objectStore(NOTES).delete(id)
    tx.objectStore(META).put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  /**
   * The whole library from scratch. A saved document it still lists keeps its text and images,
   * by id. One it does not list is deleted when it was this library's: it went while the phone
   * was away. One of the library the phone is leaving (the cursor before names another) is held
   * instead, and a held one that this library lists again is back as it was. A held copy goes
   * when its own library no longer lists it, or after HELD_FOR_MS.
   */
  async replaceAll(docs: CachedDocument[], notes: CachedNote[], cursor: Cursor, now = Date.now()): Promise<void> {
    if (this.sealed) return
    const keep = new Set(docs.map((d) => d.id))
    const before = await this.cursor()
    const saved = await this.savedIds()
    const held = await this.heldDocuments()
    const heldIds = new Set(held.map((h) => h.doc.id))
    const listed = (await settle(this.db.transaction(DOCUMENTS, "readonly").objectStore(DOCUMENTS).getAll())) as CachedDocument[]
    const leaving = leavesLibrary(before, cursor) ? before!.epoch : null

    const tx = this.db.transaction(SYNCED, "readwrite")
    const meta = tx.objectStore(META)
    const drop = (id: string) => {
      tx.objectStore(CONTENT).delete(id)
      tx.objectStore(IMAGES).delete(imagesOf(id))
      tx.objectStore(COVERS).delete(id)
      meta.delete(placeKey(id))
      meta.delete(openedKey(id))
      meta.delete(heldKey(id))
    }
    tx.objectStore(DOCUMENTS).clear()
    for (const doc of docs) tx.objectStore(DOCUMENTS).put(doc)
    const listedIds = new Set(listed.map((d) => d.id))
    for (const doc of listed) {
      if (keep.has(doc.id)) continue
      if (leaving && saved.has(doc.id)) {
        meta.put({ epoch: leaving, doc, heldAt: new Date(now).toISOString() } satisfies HeldDocument, heldKey(doc.id))
      } else drop(doc.id)
    }
    for (const id of saved) if (!keep.has(id) && !listedIds.has(id) && !heldIds.has(id)) drop(id)
    for (const h of held) {
      if (keep.has(h.doc.id)) meta.delete(heldKey(h.doc.id))
      else if (h.epoch === cursor.epoch || now - Date.parse(h.heldAt) > HELD_FOR_MS) drop(h.doc.id)
    }
    tx.objectStore(NOTES).clear()
    for (const note of notes) tx.objectStore(NOTES).put(note)
    meta.put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  /** Saved documents of libraries the phone does not sync with now. */
  async heldDocuments(): Promise<HeldDocument[]> {
    const tx = this.db.transaction(META, "readonly")
    return (await settle(tx.objectStore(META).getAll(HELD_RANGE()))) as HeldDocument[]
  }

  /** Delete every held copy of another library: the user freeing the phone's space. */
  async dropHeld(): Promise<void> {
    const held = await this.heldDocuments()
    const tx = this.db.transaction([CONTENT, IMAGES, COVERS, META], "readwrite")
    for (const { doc } of held) {
      tx.objectStore(CONTENT).delete(doc.id)
      tx.objectStore(IMAGES).delete(imagesOf(doc.id))
      tx.objectStore(COVERS).delete(doc.id)
      tx.objectStore(META).delete(placeKey(doc.id))
      tx.objectStore(META).delete(openedKey(doc.id))
      tx.objectStore(META).delete(heldKey(doc.id))
    }
    await committed(tx)
  }

  async notes(): Promise<CachedNote[]> {
    const tx = this.db.transaction(NOTES, "readonly")
    return (await settle(tx.objectStore(NOTES).getAll())) as CachedNote[]
  }

  async outbox(): Promise<OutboxEntry[]> {
    const tx = this.db.transaction(OUTBOX, "readonly")
    return (await settle(tx.objectStore(OUTBOX).getAll())) as OutboxEntry[]
  }

  /**
   * Outbox entries written or removed, with the note as the server now holds it, in one
   * transaction: a crash between them would resend a write or show a stale note.
   */
  async commitOutbox(change: {
    put?: OutboxEntry[]
    remove?: number[]
    note?: CachedNote
    dropNote?: string
  }): Promise<void> {
    const tx = this.db.transaction([OUTBOX, NOTES], "readwrite")
    for (const seq of change.remove ?? []) tx.objectStore(OUTBOX).delete(seq)
    for (const entry of change.put ?? []) tx.objectStore(OUTBOX).put(entry)
    if (change.note) tx.objectStore(NOTES).put(change.note)
    if (change.dropNote) tx.objectStore(NOTES).delete(change.dropNote)
    await committed(tx)
  }

  async studyShelves<T>(): Promise<SavedShelves<T> | null> {
    const tx = this.db.transaction(META, "readonly")
    return ((await settle(tx.objectStore(META).get(SHELVES_KEY))) as SavedShelves<T> | undefined) ?? null
  }

  async putStudyShelves<T>(saved: SavedShelves<T>): Promise<void> {
    if (this.sealed) return
    const tx = this.db.transaction(META, "readwrite")
    tx.objectStore(META).put(saved, SHELVES_KEY)
    await committed(tx)
  }

  /**
   * Every saved shelf with its cards still on the phone, in the order saved. A card sent as
   * reviewed has left the store, so it is not among them until the shelf is saved again.
   */
  async shelfCards(): Promise<Map<string, { saved: ShelfCards; cards: CachedCard[] }>> {
    const tx = this.db.transaction([SHELF_CARDS, CARDS], "readonly")
    const shelves = (await settle(tx.objectStore(SHELF_CARDS).getAll())) as ShelfCards[]
    const cards = (await settle(tx.objectStore(CARDS).getAll())) as CachedCard[]
    const byId = new Map(cards.map((c) => [c.id, c]))
    return new Map(
      shelves.map((saved) => [saved.shelf, { saved, cards: saved.cardIds.flatMap((id) => byId.get(id) ?? []) }]),
    )
  }

  /**
   * Save the shelves given, each with its cards. With `others: "drop"` every other shelf is
   * forgotten; either way a card no saved shelf holds any longer goes. Read first, then one
   * write: a card a review removes meanwhile is only removed again.
   */
  async keepShelves(shelves: { saved: ShelfCards; cards: CachedCard[] }[], others: "keep" | "drop"): Promise<void> {
    if (this.sealed) return
    const read = this.db.transaction([SHELF_CARDS, CARDS], "readonly")
    const before = (await settle(read.objectStore(SHELF_CARDS).getAll())) as ShelfCards[]
    const cardIds = (await settle(read.objectStore(CARDS).getAllKeys())) as string[]
    const given = new Set(shelves.map((s) => s.saved.shelf))
    const stay = others === "keep" ? before.filter((s) => !given.has(s.shelf)) : []
    const kept = [...stay, ...shelves.map((s) => s.saved)]
    const keptShelves = new Set(kept.map((s) => s.shelf))
    const held = new Set(kept.flatMap((s) => s.cardIds))

    const tx = this.db.transaction([SHELF_CARDS, CARDS], "readwrite")
    const sets = tx.objectStore(SHELF_CARDS)
    const store = tx.objectStore(CARDS)
    for (const old of before) if (!keptShelves.has(old.shelf)) sets.delete(old.shelf)
    for (const id of cardIds) if (!held.has(id)) store.delete(id)
    for (const { saved, cards } of shelves) {
      sets.put(saved)
      for (const card of cards) store.put(card)
    }
    await committed(tx)
  }

  async reviews(): Promise<ReviewEntry[]> {
    const tx = this.db.transaction(REVIEWS, "readonly")
    return (await settle(tx.objectStore(REVIEWS).getAll())) as ReviewEntry[]
  }

  /**
   * Reviews written or removed, the session they are filed under, and the cards a sent review
   * leaves no longer due, in one transaction: the next sync of the cards says when it is again.
   */
  async commitReviews(change: {
    put?: ReviewEntry[]
    remove?: number[]
    session?: { server: string; id: string | null }
    reviewed?: string[]
  }): Promise<void> {
    const tx = this.db.transaction([REVIEWS, META, CARDS], "readwrite")
    for (const id of change.reviewed ?? []) tx.objectStore(CARDS).delete(id)
    for (const seq of change.remove ?? []) tx.objectStore(REVIEWS).delete(seq)
    for (const entry of change.put ?? []) tx.objectStore(REVIEWS).put(entry)
    if (change.session) {
      const key = reviewSessionKey(change.session.server)
      if (change.session.id === null) tx.objectStore(META).delete(key)
      else tx.objectStore(META).put(change.session.id, key)
    }
    await committed(tx)
  }

  async reviewSession(server: string): Promise<string | null> {
    const tx = this.db.transaction(META, "readonly")
    return ((await settle(tx.objectStore(META).get(reviewSessionKey(server)))) as string | undefined) ?? null
  }

  /** Forget what was copied from the server. Unsent notes stay: only the user discards them. */
  async clear(): Promise<void> {
    const tx = this.db.transaction(SYNCED, "readwrite")
    for (const name of SYNCED) tx.objectStore(name).clear()
    await committed(tx)
  }
}
