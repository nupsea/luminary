import { ApiError, apiFetch, apiGet, apiPut } from "@/lib/apiClient"
import { type DocumentFigure, fetchDocumentFigures, figurePath } from "@/lib/sectionFigures"

import type { CachedContent, CachedDocument, CachedNote, ContentPage, Cursor, ReadingCache, SectionText } from "./cache"
import { imagePathsIn, NOTE_IMAGES } from "./images"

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
  /** The space the feed is of; absent from a server before 0.24.1. */
  library?: string
  library_name?: string | null
}

interface DocumentFields {
  id: string
  title: string
  kind: string
  format: string
  stage: string
  word_count: number
  created_at: string
  is_favorite?: boolean
  page_count?: number | null
}

interface DocumentList {
  items: DocumentFields[]
  total: number
}

/** The fields of the server's NoteResponse the phone keeps. */
export interface NoteFields {
  id: string
  document_id: string | null
  section_id: string | null
  title: string | null
  content: string
  rev: number
  created_at: string
  updated_at: string
}

interface ContentWindow {
  items: SectionText[]
  total: number
  /** Which import the window is of; absent from a server before 0.24.1. */
  revision?: string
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
    favorite: doc.is_favorite === true,
    pageCount: doc.page_count ?? 0,
  }
}

export function toCachedNote(note: NoteFields): CachedNote {
  return {
    id: note.id,
    documentId: note.document_id,
    sectionId: note.section_id,
    title: note.title,
    content: note.content,
    rev: note.rev,
    createdAt: note.created_at,
    updatedAt: note.updated_at,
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
async function documentNow(id: string): Promise<DocumentFields | null> {
  try {
    return await apiGet<DocumentFields>(`/documents/${encodeURIComponent(id)}`)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

/** The note as it stands, or null when it went between the feed and this read. */
async function noteNow(id: string): Promise<NoteFields | null> {
  try {
    return await apiGet<NoteFields>(`/notes/${encodeURIComponent(id)}`)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null
    throw err
  }
}

/** Ids the feed names, by entity, as upserts and deletes; a later change of one id wins. */
class Named {
  readonly upserts = new Set<string>()
  readonly deletes = new Set<string>()

  add(change: Change) {
    const [into, from] = change.op === "delete" ? [this.deletes, this.upserts] : [this.upserts, this.deletes]
    into.add(change.entity_id)
    from.delete(change.entity_id)
  }

  clear() {
    this.upserts.clear()
    this.deletes.clear()
  }
}

/**
 * Requests the phone has in flight at once for one job. Over Tailscale each request costs a
 * round trip of tens to hundreds of milliseconds, so one at a time made a sync after a day of
 * edits, or a long book's first save, wait on each in turn. Four keeps the one-worker server
 * answering the desktop meanwhile; images and covers use the same width.
 */
export const SYNC_FETCHES = 4

/** `run` over every item, at most `width` at once; results in the items' order. */
async function inParallel<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  async function worker() {
    for (let i = next++; i < items.length; i = next++) out[i] = await run(items[i])
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return out
}

/** Ids a list request may name at once: the server's own maximum, one page. */
const IDS_PER_LIST = 100

/**
 * The rows a list request returned for `asked`, or null when the server ignored the filter: one
 * from before 0.24.1 drops the unknown `ids` and answers with its first page instead. Its answer
 * is still taken when it names nothing unasked and is the whole list, for then every asked id
 * it leaves out is gone.
 */
function honoured<T extends { id: string }>(asked: string[], rows: T[], total: number): T[] | null {
  const wanted = new Set(asked)
  return rows.length === total && rows.every((row) => wanted.has(row.id)) ? rows : null
}

function inOrder<T extends { id: string }>(ids: string[], rows: T[]): (T | null)[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  return ids.map((id) => byId.get(id) ?? null)
}

async function documentsNamed(ids: string[]): Promise<(DocumentFields | null)[]> {
  const list = await apiGet<DocumentList>("/documents", { ids: ids.join(","), page_size: IDS_PER_LIST })
  const rows = honoured(ids, list.items, list.total)
  return rows ? inOrder(ids, rows) : inParallel(ids, SYNC_FETCHES, documentNow)
}

async function notesNamed(ids: string[]): Promise<(NoteFields | null)[]> {
  const list = await apiGet<NoteFields[]>("/notes", { ids: ids.join(",") })
  const rows = honoured(ids, list, list.length)
  return rows ? inOrder(ids, rows) : inParallel(ids, SYNC_FETCHES, noteNow)
}

/**
 * Read each id the feed upserted, a list request per hundred; one gone since is a delete. Each
 * id used to cost a request of its own, so a day of edits on the computer waited on a round
 * trip per row.
 */
async function current<F, T>(
  named: Named,
  readMany: (ids: string[]) => Promise<(F | null)[]>,
  convert: (row: F) => T,
): Promise<T[]> {
  const ids = [...named.upserts]
  const batches: string[][] = []
  for (let i = 0; i < ids.length; i += IDS_PER_LIST) batches.push(ids.slice(i, i + IDS_PER_LIST))
  const answers = (await inParallel(batches, SYNC_FETCHES, readMany)).flat()
  const found: T[] = []
  answers.forEach((row, i) => {
    if (row) found.push(convert(row))
    else named.deletes.add(ids[i])
  })
  return found
}

/** What a sync found: which documents it named, so what the phone keeps follows them. */
export interface Synced {
  /** The library was listed whole: any document may have changed while the phone was away. */
  whole: boolean
  /** Documents the feed named as changed, when not whole. */
  changed: Set<string>
}

/**
 * Bring the phone's library list and notes up to the server's change feed (#450). A first sync
 * or a `resync` (another library, a restore, pruned tombstones) lists both whole; after that
 * only what the feed names is read.
 *
 * A cursor from another address is not cleared first: the same library is often reached at a
 * new one (a renamed machine, another https port), and its documents keep their ids, so the
 * whole listing keeps every saved text it still names and drops only the rest. Clearing here
 * lost every saved document on each re-pair.
 */
export async function syncLibrary(cache: ReadingCache, server: string): Promise<Synced> {
  let cursor = await cache.cursor()
  if (cursor && cursor.server !== server) cursor = null
  let epoch = cursor?.epoch
  let since = cursor?.next ?? 0
  let whole = cursor === null
  let library: Pick<Cursor, "library" | "libraryName"> = {}
  const docs = new Named()
  const notes = new Named()
  for (;;) {
    const page = await apiGet<ChangesPage>("/changes", { epoch, since, limit: FEED_PAGE })
    if (page.resync) {
      whole = true
      docs.clear()
      notes.clear()
    }
    for (const change of page.changes) (change.entity === "note" ? notes : docs).add(change)
    epoch = page.epoch
    since = page.next
    if (page.library !== undefined) library = { library: page.library, libraryName: page.library_name ?? null }
    if (!page.more) break
  }
  const next: Cursor = { server, epoch: epoch!, next: since, ...library }
  if (whole) {
    const allNotes = await apiGet<NoteFields[]>("/notes")
    await cache.replaceAll(await allDocuments(), allNotes.map(toCachedNote), next)
    return { whole: true, changed: new Set() }
  }
  const [documents, changedNotes] = await Promise.all([
    current(docs, documentsNamed, toCached),
    current(notes, notesNamed, toCachedNote),
  ])
  const changed = new Set(documents.map((d) => d.id))
  await cache.applyChanges(
    { documents, notes: changedNotes, documentDeletes: docs.deletes, noteDeletes: notes.deletes },
    next,
  )
  return { whole: false, changed }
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
  const items = await inParallel(window.items, SYNC_FETCHES, (item) => wholeSection(documentId, item))
  return { offset, etag: res.headers.get("ETag"), total: window.total, revision: window.revision, items }
}

/**
 * Whether windows read one by one are of one import. Each names its import where the server
 * does; a server before 0.24.1 names none, and then only the section count can tell. A window
 * saved before the server named imports, beside one that names its import, cannot be compared,
 * so it is read again.
 */
function oneImport(pages: ContentPage[]): boolean {
  if (!pages.every((p) => p.total === pages[0].total)) return false
  const named = pages.filter((p) => p.revision)
  if (named.length === 0) return true
  return named.length === pages.length && named.every((p) => p.revision === named[0].revision)
}

/**
 * A document's text from the server, saved for reading offline. Each window the phone already
 * holds is asked for by its ETag, so an unchanged document costs one 304 per window. A long
 * section the window shortened is fetched whole: the saved copy is never the shortened one.
 * The first window says how many there are; the rest, and the figures, are asked for side by
 * side. Windows of different imports were read across a re-import, and are read again, once.
 */
export async function saveDocumentText(cache: ReadingCache, documentId: string): Promise<CachedContent> {
  const before = await cache.content(documentId)
  const held = (offset: number) => before?.pages.find((p) => p.offset === offset)
  const [pages, figures] = await Promise.all([
    allWindows(documentId, held).then(async (read) =>
      oneImport(read) ? read : allWindows(documentId, () => undefined),
    ),
    figuresNow(documentId, before?.figures),
  ])
  const content = { documentId, pages, figures, savedAt: new Date().toISOString() }
  await cache.putContent(content)
  return content
}

async function allWindows(
  documentId: string,
  held: (offset: number) => ContentPage | undefined,
): Promise<ContentPage[]> {
  const first = await fetchPage(documentId, 0, held(0))
  const offsets: number[] = []
  for (let offset = CONTENT_PAGE; offset < first.total; offset += CONTENT_PAGE) offsets.push(offset)
  return [first, ...(await inParallel(offsets, SYNC_FETCHES, (o) => fetchPage(documentId, o, held(o))))]
}

/**
 * The figures the desktop reader draws under each section. They are extras: a server that
 * cannot list them leaves the phone with the list it had, and the text still opens. A revoked
 * token or a server out of reach is the text's failure too, and is reported as that.
 */
async function figuresNow(documentId: string, held: DocumentFigure[] | undefined): Promise<DocumentFigure[]> {
  try {
    return await fetchDocumentFigures(documentId)
  } catch (err) {
    if (isRevoked(err) || isUnreachable(err)) throw err
    return held ?? []
  }
}

const IMAGE_FETCHES = 4

/**
 * Save the images a document's saved text names, and its figures, and drop the ones it no
 * longer has. Returns how many the server could not send, so the reader can say the copy is
 * incomplete.
 */
export async function saveDocumentImages(cache: ReadingCache, content: CachedContent): Promise<number> {
  const { documentId } = content
  const wanted = imagePathsIn(
    sectionsOf(content).map((s) => s.content),
    documentId,
  )
  for (const figure of content.figures ?? []) wanted.add(figurePath(figure))
  return (await saveImages(cache, documentId, wanted)).missing
}

/**
 * Save the images the phone's notes name, its unsent edits' included, and drop the ones none
 * names now. Every note shares one set, as on the server; a sync runs it, so a note's images
 * are on the phone before it is opened, as its text is.
 */
export async function saveNoteImages(cache: ReadingCache, server: string): Promise<SavedImages> {
  const notes = await cache.notes()
  const unsent = (await cache.outbox()).filter((e) => e.server === server && e.draft)
  const texts = [...notes.map((n) => n.content), ...unsent.map((e) => e.draft!.content)]
  return saveImages(cache, NOTE_IMAGES, imagePathsIn(texts, null))
}

export interface SavedImages {
  /** How many the server could not send. */
  missing: number
  /** Whether any was saved or dropped: an open note redraws only then. */
  changed: boolean
}

/**
 * When an image the server could not send was last asked for, by owner and path. Asked for on
 * every sync, a note naming a lost image cost a request each 30 seconds; it is asked again
 * after MISS_RETRY_MS, or when the app next starts. Kept per opened cache.
 */
const misses = new WeakMap<ReadingCache, Map<string, number>>()
export const MISS_RETRY_MS = 60 * 60_000
const missKey = (owner: string, path: string) => `${owner}\n${path}`

/** Hold exactly *wanted* under *owner*. An image already held is not fetched again: its path names one file. */
async function saveImages(cache: ReadingCache, owner: string, wanted: Set<string>): Promise<SavedImages> {
  const held = await cache.imagePaths(owner)
  const missed = misses.get(cache) ?? new Map<string, number>()
  misses.set(cache, missed)
  const now = Date.now()
  const notHeld = [...wanted].filter((path) => !held.has(path))
  const queue = notHeld.filter((path) => now - (missed.get(missKey(owner, path)) ?? -Infinity) >= MISS_RETRY_MS)
  let missing = notHeld.length - queue.length
  let saved = 0
  async function worker() {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const res = await apiFetch(path)
      if (res.status === 401) throw new ApiError(res.status, res.statusText, await res.text().catch(() => ""))
      const type = res.headers.get("Content-Type") ?? ""
      if (!res.ok || !type.startsWith("image/")) {
        // A server error is asked again at the next sync; an image it does not have, later.
        if (res.status < 500) missed.set(missKey(owner, path), Date.now())
        missing++
        continue
      }
      missed.delete(missKey(owner, path))
      await cache.putImage({ documentId: owner, path, type, bytes: await res.arrayBuffer() })
      saved++
    }
  }
  await Promise.all(Array.from({ length: IMAGE_FETCHES }, worker))
  const gone = [...held].filter((path) => !wanted.has(path))
  await cache.dropImages(owner, gone)
  return { missing, changed: saved > 0 || gone.length > 0 }
}

const COVER_FETCHES = 4

/**
 * Save the cover of each listed document the phone has not asked for since its stage changed,
 * so the library's tiles draw offline. A server with no cover answers 204 and the tile draws
 * its own; one that fails is asked again at the next sync. Returns whether any was saved.
 */
export async function saveCovers(cache: ReadingCache, docs: CachedDocument[]): Promise<boolean> {
  const held = await cache.coverStages()
  const queue = docs.filter((doc) => held.get(doc.id) !== doc.stage)
  let changed = false
  async function worker() {
    for (let doc = queue.shift(); doc !== undefined; doc = queue.shift()) {
      const res = await apiFetch(`/documents/${encodeURIComponent(doc.id)}/cover`)
      if (res.status === 401) throw new ApiError(res.status, res.statusText, await res.text().catch(() => ""))
      const type = res.headers.get("Content-Type") ?? ""
      if (res.status === 204) {
        await cache.putCover({ documentId: doc.id, stage: doc.stage, type: "", bytes: null })
      } else if (res.ok && type.startsWith("image/")) {
        const bytes = await res.arrayBuffer()
        await cache.putCover({ documentId: doc.id, stage: doc.stage, type, bytes })
        changed = true
      }
    }
  }
  await Promise.all(Array.from({ length: COVER_FETCHES }, worker))
  return changed
}

/**
 * Star or unstar a document on the server, then on the phone: the feed would bring the change
 * back at the next sync, but the tile should not wait for it. Needs the server; throws offline.
 */
export async function setFavorite(cache: ReadingCache, doc: CachedDocument, favorite: boolean): Promise<void> {
  await apiPut(`/documents/${encodeURIComponent(doc.id)}/favorite`, { is_favorite: favorite })
  await cache.putDocument({ ...doc, favorite })
}

/**
 * A server from before the phone could star: it has no such route, so it answers with the
 * framework's own 404 or 405, not a document's "not found".
 */
export function isOlderServer(err: unknown): boolean {
  if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 405)) return false
  try {
    const detail = (JSON.parse(err.body) as { detail?: unknown }).detail
    return detail === "Not Found" || detail === "Method Not Allowed"
  } catch {
    return false
  }
}

export function sectionsOf(content: CachedContent): SectionText[] {
  return content.pages.flatMap((p) => p.items)
}

/** True when the request never reached a server: the phone is offline or the server is away. */
export function isUnreachable(err: unknown): boolean {
  return err instanceof TypeError
}

/** Why the server refused this phone's token: the `code` of its 401, or null for none given. */
function refusalCode(err: ApiError): string | null {
  try {
    const code = (JSON.parse(err.body) as { code?: unknown }).code
    return typeof code === "string" ? code : null
  } catch {
    return null
  }
}

/**
 * The server revoked this phone's pairing: what it copied from the library must go. A server
 * from before refusals carried a code cannot tell a revoke from another refusal, so its 401
 * is taken as one, as it always was: a revoked phone never keeps the library.
 */
export function isRevoked(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 401) return false
  const code = refusalCode(err)
  return code === null || code === "device_revoked"
}

/**
 * The server at the paired address does not know this phone's token: another Luminary answers
 * there, or this one's library was replaced. The phone is not revoked, so it keeps its copy and
 * stops asking until it is paired again.
 */
export function isUnknownHere(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401 && refusalCode(err) === "device_unknown"
}
