/** What the phone keeps to read without a network (#454): IndexedDB in the app's webview. */

import type { Place } from "./place"

export interface CachedDocument {
  id: string
  title: string
  kind: string
  format: string
  stage: string
  wordCount: number
  createdAt: string
}

export interface SectionText {
  section_id: string
  heading: string
  level: number
  section_order: number
  content: string
  content_source: string
  truncated: boolean
}

/** One window of GET /sections/{id}/content as stored, with the ETag that revalidates it. */
export interface ContentPage {
  offset: number
  etag: string | null
  total: number
  items: SectionText[]
}

export interface CachedContent {
  documentId: string
  pages: ContentPage[]
  savedAt: string
}

/** An image a document's text names, kept as bytes: older WebKit cannot store a Blob in IndexedDB. */
export interface CachedImage {
  documentId: string
  path: string
  type: string
  bytes: ArrayBuffer
}

/** Where the change feed left off, and for which server: another server's cursor means nothing. */
export interface Cursor {
  server: string
  epoch: string
  next: number
}

const DB_NAME = "luminary-reading"
const DOCUMENTS = "documents"
const CONTENT = "content"
const IMAGES = "images"
const META = "meta"
const CURSOR_KEY = "cursor"
const ALL = [DOCUMENTS, CONTENT, IMAGES, META]

/** Where the reader left a document (#656): kept with the cursor, so it goes when the copy does. */
const placeKey = (documentId: string) => `place:${documentId}`

/** Every image key of one document: keys are [documentId, path]. */
function imagesOf(documentId: string): IDBKeyRange {
  return IDBKeyRange.bound([documentId], [documentId, []])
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

  private constructor(db: IDBDatabase) {
    this.db = db
  }

  static async open(): Promise<ReadingCache> {
    const request = indexedDB.open(DB_NAME, 2)
    request.onupgradeneeded = (event) => {
      const db = request.result
      if (event.oldVersion < 1) {
        db.createObjectStore(DOCUMENTS, { keyPath: "id" })
        db.createObjectStore(CONTENT, { keyPath: "documentId" })
        db.createObjectStore(META)
      }
      if (event.oldVersion < 2) db.createObjectStore(IMAGES, { keyPath: ["documentId", "path"] })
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

  async images(documentId: string): Promise<CachedImage[]> {
    const tx = this.db.transaction(IMAGES, "readonly")
    return (await settle(tx.objectStore(IMAGES).getAll(imagesOf(documentId)))) as CachedImage[]
  }

  async imagePaths(documentId: string): Promise<Set<string>> {
    const tx = this.db.transaction(IMAGES, "readonly")
    const keys = (await settle(tx.objectStore(IMAGES).getAllKeys(imagesOf(documentId)))) as [string, string][]
    return new Set(keys.map(([, path]) => path))
  }

  async putImage(image: CachedImage): Promise<void> {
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
  async applyChanges(upserts: CachedDocument[], deletes: Iterable<string>, cursor: Cursor): Promise<void> {
    const tx = this.db.transaction(ALL, "readwrite")
    for (const doc of upserts) tx.objectStore(DOCUMENTS).put(doc)
    for (const id of deletes) {
      tx.objectStore(DOCUMENTS).delete(id)
      tx.objectStore(CONTENT).delete(id)
      tx.objectStore(IMAGES).delete(imagesOf(id))
      tx.objectStore(META).delete(placeKey(id))
    }
    tx.objectStore(META).put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  /** The whole library from scratch; text and images stay only for documents still in it. */
  async replaceDocuments(docs: CachedDocument[], cursor: Cursor): Promise<void> {
    const keep = new Set(docs.map((d) => d.id))
    const saved = await this.savedIds()
    const tx = this.db.transaction(ALL, "readwrite")
    tx.objectStore(DOCUMENTS).clear()
    for (const doc of docs) tx.objectStore(DOCUMENTS).put(doc)
    for (const id of saved) {
      if (keep.has(id)) continue
      tx.objectStore(CONTENT).delete(id)
      tx.objectStore(IMAGES).delete(imagesOf(id))
    }
    tx.objectStore(META).put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction(ALL, "readwrite")
    for (const name of ALL) tx.objectStore(name).clear()
    await committed(tx)
  }
}
