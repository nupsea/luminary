/** What the phone keeps to read without a network (#454): IndexedDB in the app's webview. */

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

/** Where the change feed left off, and for which server: another server's cursor means nothing. */
export interface Cursor {
  server: string
  epoch: string
  next: number
}

const DB_NAME = "luminary-reading"
const DOCUMENTS = "documents"
const CONTENT = "content"
const META = "meta"
const CURSOR_KEY = "cursor"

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
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore(DOCUMENTS, { keyPath: "id" })
      db.createObjectStore(CONTENT, { keyPath: "documentId" })
      db.createObjectStore(META)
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

  /** A feed delta and its cursor in one transaction, so a crash never skips or replays half. */
  async applyChanges(upserts: CachedDocument[], deletes: Iterable<string>, cursor: Cursor): Promise<void> {
    const tx = this.db.transaction([DOCUMENTS, CONTENT, META], "readwrite")
    for (const doc of upserts) tx.objectStore(DOCUMENTS).put(doc)
    for (const id of deletes) {
      tx.objectStore(DOCUMENTS).delete(id)
      tx.objectStore(CONTENT).delete(id)
    }
    tx.objectStore(META).put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  /** The whole library from scratch; text stays only for documents still in it. */
  async replaceDocuments(docs: CachedDocument[], cursor: Cursor): Promise<void> {
    const keep = new Set(docs.map((d) => d.id))
    const saved = await this.savedIds()
    const tx = this.db.transaction([DOCUMENTS, CONTENT, META], "readwrite")
    tx.objectStore(DOCUMENTS).clear()
    for (const doc of docs) tx.objectStore(DOCUMENTS).put(doc)
    for (const id of saved) if (!keep.has(id)) tx.objectStore(CONTENT).delete(id)
    tx.objectStore(META).put(cursor, CURSOR_KEY)
    await committed(tx)
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction([DOCUMENTS, CONTENT, META], "readwrite")
    for (const name of [DOCUMENTS, CONTENT, META]) tx.objectStore(name).clear()
    await committed(tx)
  }
}
