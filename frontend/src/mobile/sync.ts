import { ApiError, apiFetch, apiGet } from "@/lib/apiClient"

import type { CachedContent, CachedDocument, ContentPage, ReadingCache, SectionText } from "./cache"
import { imagePathsIn } from "./images"

interface Change {
  entity: "document" | "note"
  entity_id: string
  op: "upsert" | "delete"
}

interface ChangesPage {
  epoch: string
  changes: Change[]
  next: number
  more: boolean
  resync: boolean
}

interface DocumentFields {
  id: string
  title: string
  kind: string
  format: string
  stage: string
  word_count: number
  created_at: string
}

interface DocumentList {
  items: DocumentFields[]
  total: number
}

interface ContentWindow {
  items: SectionText[]
  total: number
}

const FEED_PAGE = 1000
const LIST_PAGE = 100
/** Sections per content request: the server's own maximum. */
export const CONTENT_PAGE = 200

function toCached(doc: DocumentFields): CachedDocument {
  return {
    id: doc.id,
    title: doc.title,
    kind: doc.kind,
    format: doc.format,
    stage: doc.stage,
    wordCount: doc.word_count,
    createdAt: doc.created_at,
  }
}

async function allDocuments(): Promise<CachedDocument[]> {
  const docs: CachedDocument[] = []
  for (let page = 1; ; page++) {
    const list = await apiGet<DocumentList>("/documents", { page, page_size: LIST_PAGE, sort: "newest" })
    docs.push(...list.items.map(toCached))
    if (list.items.length < LIST_PAGE || docs.length >= list.total) return docs
  }
}

/** The document as it stands, or null when it went between the feed and this read. */
async function documentNow(id: string): Promise<CachedDocument | null> {
  try {
    return toCached(await apiGet<DocumentFields>(`/documents/${encodeURIComponent(id)}`))
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

/**
 * Bring the phone's library list up to the server's change feed (#450). A first sync or a
 * `resync` (another library, a restore, pruned tombstones) lists the library whole; after that
 * only the documents the feed names are read. Notes are #455's.
 */
export async function syncLibrary(cache: ReadingCache, server: string): Promise<void> {
  let cursor = await cache.cursor()
  if (cursor && cursor.server !== server) {
    await cache.clear()
    cursor = null
  }
  let epoch = cursor?.epoch
  let since = cursor?.next ?? 0
  let whole = cursor === null
  const upserts = new Set<string>()
  const deletes = new Set<string>()
  for (;;) {
    const page = await apiGet<ChangesPage>("/changes", { epoch, since, limit: FEED_PAGE })
    if (page.resync) {
      whole = true
      upserts.clear()
      deletes.clear()
    }
    for (const change of page.changes) {
      if (change.entity !== "document") continue
      if (change.op === "delete") {
        deletes.add(change.entity_id)
        upserts.delete(change.entity_id)
      } else {
        upserts.add(change.entity_id)
        deletes.delete(change.entity_id)
      }
    }
    epoch = page.epoch
    since = page.next
    if (!page.more) break
  }
  const next = { server, epoch, next: since }
  if (whole) {
    await cache.replaceDocuments(await allDocuments(), next)
    return
  }
  const current: CachedDocument[] = []
  for (const id of upserts) {
    const doc = await documentNow(id)
    if (doc) current.push(doc)
    else deletes.add(id)
  }
  await cache.applyChanges(current, deletes, next)
}

async function wholeSection(documentId: string, item: SectionText): Promise<SectionText> {
  if (!item.truncated) return item
  const path = `/sections/${encodeURIComponent(documentId)}/content/${encodeURIComponent(item.section_id)}`
  return apiGet<SectionText>(path)
}

async function fetchPage(documentId: string, offset: number, cached?: ContentPage): Promise<ContentPage> {
  const res = await apiFetch(`/sections/${encodeURIComponent(documentId)}/content`, {
    params: { offset, limit: CONTENT_PAGE },
    headers: cached?.etag ? { "If-None-Match": cached.etag } : undefined,
  })
  if (res.status === 304 && cached) return cached
  if (!res.ok) throw new ApiError(res.status, res.statusText, await res.text().catch(() => ""))
  const window = (await res.json()) as ContentWindow
  const items: SectionText[] = []
  for (const item of window.items) items.push(await wholeSection(documentId, item))
  return { offset, etag: res.headers.get("ETag"), total: window.total, items }
}

/**
 * A document's text from the server, saved for reading offline. Each window the phone already
 * holds is asked for by its ETag, so an unchanged document costs one 304 per window. A long
 * section the window shortened is fetched whole: the saved copy is never the shortened one.
 */
export async function saveDocumentText(cache: ReadingCache, documentId: string): Promise<CachedContent> {
  const before = await cache.content(documentId)
  const pages: ContentPage[] = []
  for (let offset = 0; offset === 0 || offset < pages[pages.length - 1].total; offset += CONTENT_PAGE) {
    pages.push(await fetchPage(documentId, offset, before?.pages.find((p) => p.offset === offset)))
  }
  const content = { documentId, pages, savedAt: new Date().toISOString() }
  await cache.putContent(content)
  return content
}

const IMAGE_FETCHES = 4

/**
 * Save the images a document's saved text names, and drop the ones it no longer names. An image
 * already held is not fetched again: its path names one file. Returns how many the server could
 * not send, so the reader can say the copy is incomplete.
 */
export async function saveDocumentImages(cache: ReadingCache, content: CachedContent): Promise<number> {
  const { documentId } = content
  const wanted = imagePathsIn(
    sectionsOf(content).map((s) => s.content),
    documentId,
  )
  const held = await cache.imagePaths(documentId)
  const queue = [...wanted].filter((path) => !held.has(path))
  let missing = 0
  async function worker() {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const res = await apiFetch(path)
      if (res.status === 401) throw new ApiError(res.status, res.statusText, await res.text().catch(() => ""))
      const type = res.headers.get("Content-Type") ?? ""
      if (!res.ok || !type.startsWith("image/")) {
        missing++
        continue
      }
      await cache.putImage({ documentId, path, type, bytes: await res.arrayBuffer() })
    }
  }
  await Promise.all(Array.from({ length: IMAGE_FETCHES }, worker))
  await cache.dropImages(
    documentId,
    [...held].filter((path) => !wanted.has(path)),
  )
  return missing
}

export function sectionsOf(content: CachedContent): SectionText[] {
  return content.pages.flatMap((p) => p.items)
}

/** True when the request never reached a server: the phone is offline or the server is away. */
export function isUnreachable(err: unknown): boolean {
  return err instanceof TypeError
}

export function isRevoked(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401
}
