import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configureTransport, NoAnswerError } from "@/lib/apiClient"
import type { DocumentFigure } from "@/lib/sectionFigures"

import { HELD_FOR_MS, ReadingCache, type SectionText } from "./cache"
import { NOTE_IMAGES } from "./images"
import { type KeepChoices, keepOnPhone, keptDocuments } from "./keep"
import {
  CONTENT_PAGE,
  isOlderServer,
  isRevoked,
  isUnknownHere,
  isUnreachable,
  MISS_RETRY_MS,
  type NoteFields,
  saveDocumentImages,
  saveCovers,
  saveDocumentText,
  saveNoteImages,
  sectionsOf,
  setFavorite,
  SYNC_FETCHES,
  syncLibrary,
} from "./sync"

const ORIGIN = "https://mac.tail1234.ts.net"

interface Doc {
  id: string
  title: string
  sections: { id: string; text: string }[]
  favorite?: boolean
  stage?: string
}

/** The few routes the phone reads, over an in-memory library with a change log. */
class FakeServer {
  docs = new Map<string, Doc>()
  log: { seq: number; id: string; op: "upsert" | "delete"; entity: "document" | "note" }[] = []
  epoch = "e1"
  revoked = false
  /** A 401 naming why, as the server has since refusals carried a `code`. */
  refusal: "device_revoked" | "device_unknown" | null = null
  /** A computer asleep on the tailnet: the request is neither answered nor refused. */
  silent = false
  offline = false
  inlineLimit = 1000
  files = new Map<string, { type: string; body: string }>()
  notes: NoteFields[] = []
  /** A document's extracted figures; one not here has none. */
  figures = new Map<string, DocumentFigure[]>()
  figuresFail = false
  requests: { path: string; ifNoneMatch: string | null }[] = []
  /** Documents whose cover the server cannot draw: it answers 204. */
  noCover = new Set<string>()
  /** A server from before the favorite route: the framework's own 404. */
  routeless = false
  /** A server before 0.24.1: no `ids` filter, no space in the feed, no import on a window. */
  older = false
  /** Documents whose text the server fails to send: a 500. */
  broken = new Set<string>()
  library = "default"
  libraryName: string | null = null

  put(doc: Doc) {
    this.docs.set(doc.id, doc)
    this.record(doc.id, "upsert")
  }

  remove(id: string) {
    this.docs.delete(id)
    this.record(id, "delete")
  }

  /** A note written on the computer: the feed names it; `notes` holds what it is now. */
  logNote(id: string, op: "upsert" | "delete") {
    this.record(id, op, "note")
  }

  private seq = 0

  private record(id: string, op: "upsert" | "delete", entity: "document" | "note" = "document") {
    this.log = this.log.filter((c) => c.id !== id)
    this.log.push({ seq: ++this.seq, id, op, entity })
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch")
    const url = new URL(String(input))
    const ifNoneMatch = new Headers(init?.headers).get("If-None-Match")
    const path = url.pathname.replace(/^\/api/, "")
    this.requests.push({ path, ifNoneMatch })
    if (this.revoked) return json({ detail: "revoked" }, 401)
    if (this.refusal) return json({ detail: "refused", code: this.refusal }, 401)
    if (this.silent) return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    const q = url.searchParams
    if (path === "/changes") return json(this.changes(q))
    if (path === "/notes") {
      const asked = !this.older && q.get("ids")?.split(",")
      return json(asked ? this.notes.filter((n) => asked.includes(n.id)) : this.notes)
    }
    const star = path.match(/^\/documents\/([^/]+)\/favorite$/)
    if (star && this.routeless) return json({ detail: "Not Found" }, 404)
    if (star && init?.method === "PUT") {
      const doc = this.docs.get(star[1])
      if (!doc) return json({ detail: "Document not found" }, 404)
      this.put({ ...doc, favorite: (JSON.parse(String(init.body)) as { is_favorite: boolean }).is_favorite })
      return json({ document_id: doc.id, is_favorite: doc.favorite })
    }
    const cover = path.match(/^\/documents\/([^/]+)\/cover$/)
    if (cover && this.noCover.has(cover[1])) return new Response(null, { status: 204 })
    const figures = path.match(/^\/documents\/([^/]+)\/images$/)
    if (figures) {
      if (this.figuresFail) return json({ detail: "boom" }, 500)
      const all = this.figures.get(figures[1]) ?? []
      const page = Number(q.get("page") ?? 1)
      const size = Number(q.get("page_size") ?? 20)
      return json({ items: all.slice((page - 1) * size, page * size), total: all.length, page, page_size: size })
    }
    if (path === "/documents") {
      const asked = !this.older && q.get("ids")?.split(",")
      const items = [...this.docs.values()].filter((d) => !asked || asked.includes(d.id)).map(docFields)
      return json({ items, total: items.length, page: 1, page_size: 100 })
    }
    const doc = path.match(/^\/documents\/([^/]+)$/)
    if (doc) return this.docs.has(doc[1]) ? json(docFields(this.docs.get(doc[1])!)) : json({}, 404)
    const whole = path.match(/^\/sections\/([^/]+)\/content\/([^/]+)$/)
    if (whole) {
      const s = this.docs.get(whole[1])!.sections.find((x) => x.id === whole[2])!
      return json(this.item(s, false))
    }
    const window = path.match(/^\/sections\/([^/]+)\/content$/)
    if (window) {
      if (this.broken.has(window[1])) return json({ detail: "boom" }, 500)
      const all = this.docs.get(window[1])!.sections
      const offset = Number(q.get("offset"))
      const items = all.slice(offset, offset + Number(q.get("limit"))).map((s) => this.item(s, true))
      const revision = this.older ? undefined : String(hash(all.map((s) => s.id).join("\n")))
      const body = JSON.stringify({ items, total: all.length, offset, limit: Number(q.get("limit")), revision })
      const etag = `"${body.length}-${hash(body)}"`
      if (ifNoneMatch === etag) return new Response(null, { status: 304 })
      return new Response(body, { status: 200, headers: { ETag: etag, "Content-Type": "application/json" } })
    }
    const file = this.files.get(path)
    if (file) return new Response(file.body, { status: 200, headers: { "Content-Type": file.type } })
    return json({}, 404)
  }

  private changes(q: URLSearchParams) {
    const since = Number(q.get("since") ?? 0)
    const resync = q.get("epoch") !== null && q.get("epoch") !== this.epoch
    const from = resync ? 0 : since
    const limit = Number(q.get("limit"))
    const after = this.log.filter((c) => c.seq > from)
    const page = after.slice(0, limit)
    return {
      epoch: this.epoch,
      changes: page.map((c) => ({ seq: c.seq, entity: c.entity, entity_id: c.id, op: c.op, at: "2026-12-11T00:00:00Z" })),
      next: page.at(-1)?.seq ?? from,
      more: after.length > limit,
      resync,
      ...(this.older ? {} : { library: this.library, library_name: this.libraryName }),
    }
  }

  private item(s: { id: string; text: string }, inline: boolean): SectionText {
    const cut = inline && s.text.length > this.inlineLimit
    return {
      section_id: s.id,
      heading: s.id,
      level: 1,
      section_order: 0,
      content: cut ? s.text.slice(0, this.inlineLimit) : s.text,
      content_source: "body",
      truncated: cut,
    }
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function hash(text: string): number {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return h
}

function docFields(doc: Doc) {
  return {
    id: doc.id,
    title: doc.title,
    kind: "book",
    format: "epub",
    stage: doc.stage ?? "complete",
    word_count: 10,
    page_count: 3,
    is_favorite: doc.favorite === true,
    created_at: `2026-12-${doc.id.padStart(2, "0")}T00:00:00Z`,
  }
}

function note(id: string, content = "Note."): NoteFields {
  return {
    id,
    document_id: null,
    section_id: null,
    title: null,
    content,
    rev: 1,
    created_at: "2026-12-27T00:00:00Z",
    updated_at: "2026-12-27T00:00:00Z",
  }
}

function book(id: string, sections = 1, text = "Text."): Doc {
  return { id, title: `Book ${id}`, sections: Array.from({ length: sections }, (_, i) => ({ id: `${id}-s${i}`, text })) }
}

let server: FakeServer
let cache: ReadingCache

beforeEach(async () => {
  // The phone app's own origin; apiClient resolves query URLs against it.
  vi.stubGlobal("window", { location: { origin: "tauri://localhost" } })
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
  server = new FakeServer()
  configureTransport({ baseUrl: `${ORIGIN}/api`, fetch: server.fetch })
  cache = await ReadingCache.open()
})

afterEach(() => {
  cache.close()
  vi.unstubAllGlobals()
})

const ids = async () => (await cache.documents()).map((d) => d.id).sort()

describe("syncLibrary", () => {
  it("lists the library whole the first time, then reads only what the feed names", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["1", "2"])

    server.put(book("3"))
    server.requests = []
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["1", "2", "3"])
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/documents"])
  })

  it("reads a day of changes a hundred to a request, where it made one each", async () => {
    for (let i = 1; i <= 150; i++) server.put(book(String(i)))
    await syncLibrary(cache, ORIGIN)
    for (let i = 1; i <= 150; i++) server.put({ ...book(String(i)), title: `New ${i}` })
    server.remove("7")
    server.requests = []
    const synced = await syncLibrary(cache, ORIGIN)
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/documents", "/documents"])
    expect((await cache.documents()).length).toBe(149)
    expect((await cache.documents()).every((d) => d.title.startsWith("New"))).toBe(true)
    expect(synced).toEqual({ whole: false, changed: new Set((await cache.documents()).map((d) => d.id)) })
  })

  it("reads each id alone from a server that ignores the filter, and trusts one whose whole list it asked for", async () => {
    server.older = true
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    server.put({ ...book("2"), title: "New 2" })
    server.requests = []
    await syncLibrary(cache, ORIGIN)
    // Its first page names 1, which was not asked for: the filter was dropped.
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/documents", "/documents/2"])
    expect((await cache.documents()).find((d) => d.id === "2")?.title).toBe("New 2")

    server.remove("1")
    server.put({ ...book("2"), title: "Newer 2" })
    server.requests = []
    await syncLibrary(cache, ORIGIN)
    // Its whole list is the one document asked for: nothing needs asking again.
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/documents"])
    expect(await ids()).toEqual(["2"])
  })

  it("reads the notes the feed names in one request", async () => {
    server.notes = [note("n1"), note("n2")]
    await syncLibrary(cache, ORIGIN)
    server.notes = [{ ...note("n1"), content: "Edited." }]
    server.logNote("n1", "upsert")
    server.logNote("n2", "upsert")
    server.requests = []
    await syncLibrary(cache, ORIGIN)
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/notes"])
    expect((await cache.notes()).map((n) => [n.id, n.content])).toEqual([["n1", "Edited."]])
  })

  it("reads every document the feed names, gone ones as deletes", async () => {
    for (const id of ["1", "2", "3", "4", "5", "6"]) server.put(book(id))
    await syncLibrary(cache, ORIGIN)
    for (const id of ["1", "2", "3", "4", "5"]) server.put({ ...book(id), title: `New ${id}` })
    server.put(book("7"))
    // Named by the feed, then gone before it is read: the read's 404 is a delete.
    server.docs.delete("2")

    await syncLibrary(cache, ORIGIN)

    const docs = await cache.documents()
    expect(docs.map((d) => d.id).sort()).toEqual(["1", "3", "4", "5", "6", "7"])
    expect(docs.filter((d) => d.title.startsWith("New")).map((d) => d.id).sort()).toEqual(["1", "3", "4", "5"])
  })

  it("drops a deleted document and the text saved for it", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")

    server.remove("1")
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["2"])
    expect(await cache.content("1")).toBeNull()
  })

  it("starts over on a resync and keeps text only for documents still there", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")
    await saveDocumentText(cache, "2")

    server.epoch = "e2"
    server.docs.delete("1")
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["2"])
    expect([...(await cache.savedIds())]).toEqual(["2"])
  })

  it("never shows one server's library under another's", async () => {
    server.put(book("1"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")

    const other = "https://other.tail1234.ts.net"
    server.docs.clear()
    server.log = []
    server.put(book("9"))
    configureTransport({ baseUrl: `${other}/api`, fetch: server.fetch })
    await syncLibrary(cache, other)
    expect(await ids()).toEqual(["9"])
    expect(await cache.savedIds()).toEqual(new Set())
  })

  it("holds another space's saved documents out of sight, and has them back on return", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")
    await cache.putPlace("1", { sectionId: "1-s0", fraction: 0.5 })
    const home = { docs: new Map(server.docs), log: [...server.log] }

    // The phone paired into another space on the same computer: its own database and list.
    server.library = "work"
    server.epoch = "e-work"
    server.docs.clear()
    server.log = []
    server.put(book("9"))
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["9"])
    expect((await cache.heldDocuments()).map((h) => [h.doc.id, h.epoch])).toEqual([["1", "e1"]])
    expect(await cache.content("1")).not.toBeNull()

    // Back in the first space, which deleted nothing: the copy reads where it was left.
    server.library = "default"
    server.epoch = "e1"
    server.docs = home.docs
    server.log = home.log
    await syncLibrary(cache, ORIGIN)
    expect(await ids()).toEqual(["1", "2"])
    expect(await cache.heldDocuments()).toEqual([])
    expect(await cache.content("1")).not.toBeNull()
    expect(await cache.place("1")).toEqual({ sectionId: "1-s0", fraction: 0.5 })
  })

  it("deletes a held copy its own library no longer lists, or all of them when asked", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")
    await saveDocumentText(cache, "2")

    server.library = "work"
    server.epoch = "e-work"
    server.docs.clear()
    server.log = []
    server.put(book("9"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "9")
    expect((await cache.heldDocuments()).map((h) => h.doc.id).sort()).toEqual(["1", "2"])

    // The first space deleted document 1 while the phone read the other.
    server.library = "default"
    server.epoch = "e1"
    server.docs.clear()
    server.log = []
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    expect([...(await cache.savedIds())].sort()).toEqual(["2", "9"])
    expect((await cache.heldDocuments()).map((h) => h.doc.id)).toEqual(["9"])

    await cache.dropHeld()
    expect([...(await cache.savedIds())]).toEqual(["2"])
    expect(await cache.heldDocuments()).toEqual([])
  })

  it("lets a held copy go after half a year", async () => {
    server.put(book("1"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")
    server.library = "work"
    server.epoch = "e-work"
    server.docs.clear()
    server.log = []
    await syncLibrary(cache, ORIGIN)
    expect(await cache.heldDocuments()).toHaveLength(1)

    const later = Date.now() + HELD_FOR_MS + 1
    await cache.replaceAll([], [], { server: ORIGIN, epoch: "e-work", next: 0, library: "work" }, later)
    expect(await cache.heldDocuments()).toEqual([])
    expect(await cache.savedIds()).toEqual(new Set())
  })

  it("keeps every saved text when the same library is reached at a new address", async () => {
    // A re-pair at another https port or a renamed machine once cleared the phone whole.
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")
    await cache.putPlace("1", { sectionId: "1-s0", fraction: 0.5 })

    const moved = "https://mac.tail1234.ts.net:8443"
    configureTransport({ baseUrl: `${moved}/api`, fetch: server.fetch })
    await syncLibrary(cache, moved)

    expect(await ids()).toEqual(["1", "2"])
    expect([...(await cache.savedIds())]).toEqual(["1"])
    expect(await cache.place("1")).toEqual({ sectionId: "1-s0", fraction: 0.5 })
    expect((await cache.cursor())?.server).toBe(moved)
  })

  it("tells a revoke from a server that does not know the phone", async () => {
    server.refusal = "device_revoked"
    expect(isRevoked(await syncLibrary(cache, ORIGIN).catch((e: unknown) => e))).toBe(true)

    server.refusal = "device_unknown"
    const unknown = await syncLibrary(cache, ORIGIN).catch((e: unknown) => e)
    expect(isUnknownHere(unknown)).toBe(true)
    expect(isRevoked(unknown)).toBe(false)
    expect(isUnreachable(unknown)).toBe(false)
  })

  it("takes a 401 with no code, from a server before codes, as a revoke", async () => {
    server.revoked = true
    const legacy = await syncLibrary(cache, ORIGIN).catch((e: unknown) => e)
    expect(isRevoked(legacy)).toBe(true)
    expect(isUnknownHere(legacy)).toBe(false)
  })

  it("gives up on a server that never answers, as on one out of reach", async () => {
    vi.useFakeTimers()
    try {
      server.silent = true
      configureTransport({ baseUrl: `${ORIGIN}/api`, fetch: server.fetch, answerWithinMs: 20_000 })
      const pending = syncLibrary(cache, ORIGIN).catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(20_000)
      const err = await pending
      expect(err).toBeInstanceOf(NoAnswerError)
      expect(isUnreachable(err)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("names a revoked pairing and an unreachable server apart", async () => {
    server.revoked = true
    const revoked = await syncLibrary(cache, ORIGIN).catch((e: unknown) => e)
    expect(isRevoked(revoked)).toBe(true)
    expect(isUnreachable(revoked)).toBe(false)

    server.revoked = false
    server.offline = true
    const away = await syncLibrary(cache, ORIGIN).catch((e: unknown) => e)
    expect(isUnreachable(away)).toBe(true)
    expect(isRevoked(away)).toBe(false)
  })
})

describe("saveDocumentText", () => {
  it("saves every window, and a section the window shortened is saved whole", async () => {
    const long = "x".repeat(2500)
    server.put(book("1", CONTENT_PAGE + 3, long))
    const saved = await saveDocumentText(cache, "1")
    const sections = sectionsOf(saved)
    expect(sections).toHaveLength(CONTENT_PAGE + 3)
    expect(sections.every((s) => s.content === long && !s.truncated)).toBe(true)
  })

  it("asks for a long book's windows side by side and keeps its sections in order", async () => {
    const doc = book("1", CONTENT_PAGE * 3 + 5)
    doc.sections.forEach((s, i) => (s.text = `Section ${i}.`))
    server.put(doc)
    let inFlight = 0
    let most = 0
    configureTransport({
      baseUrl: `${ORIGIN}/api`,
      fetch: async (input, init) => {
        inFlight++
        most = Math.max(most, inFlight)
        await new Promise((r) => setTimeout(r, 1))
        try {
          return await server.fetch(input, init)
        } finally {
          inFlight--
        }
      },
    })

    const saved = sectionsOf(await saveDocumentText(cache, "1"))

    expect(saved.map((s) => s.content)).toEqual(doc.sections.map((s) => s.text))
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(SYNC_FETCHES + 1) // the windows, and the figure list beside them
  })

  it("reads a book again whole when its windows disagree on its length", async () => {
    // Re-imported between two windows: a copy made of both would mix two versions.
    server.put(book("1", CONTENT_PAGE + 1, "Old."))
    let windows = 0
    configureTransport({
      baseUrl: `${ORIGIN}/api`,
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/content") && ++windows === 1) {
          const res = await server.fetch(input, init)
          server.docs.set("1", book("1", CONTENT_PAGE + 2, "New."))
          return res
        }
        return server.fetch(input, init)
      },
    })

    const saved = sectionsOf(await saveDocumentText(cache, "1"))

    expect(saved).toHaveLength(CONTENT_PAGE + 2)
    expect(saved.every((s) => s.content === "New.")).toBe(true)
  })

  it("reads a book again whole when it was re-imported between windows at the same length", async () => {
    // Every import makes new section ids: the server names the import, so a book that kept its
    // section count is caught too, which the count alone let through.
    server.put(book("1", CONTENT_PAGE + 1, "Old."))
    let windows = 0
    configureTransport({
      baseUrl: `${ORIGIN}/api`,
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname.endsWith("/content") && ++windows === 1) {
          const res = await server.fetch(input, init)
          const again = book("1", CONTENT_PAGE + 1, "New.")
          again.sections = again.sections.map((s) => ({ ...s, id: `${s.id}-again` }))
          server.docs.set("1", again)
          return res
        }
        return server.fetch(input, init)
      },
    })

    const saved = sectionsOf(await saveDocumentText(cache, "1"))

    expect(saved).toHaveLength(CONTENT_PAGE + 1)
    expect(saved.every((s) => s.content === "New.")).toBe(true)
    expect(windows).toBe(4)
  })

  it("writes nothing the server sent once sealed by a revoke", async () => {
    server.put(book("1"))
    await syncLibrary(cache, ORIGIN)
    const content = await saveDocumentText(cache, "1")
    cache.seal()
    await cache.clear()
    await cache.putContent(content)
    await syncLibrary(cache, ORIGIN).catch(() => {})
    expect(await cache.savedIds()).toEqual(new Set())
    expect(await cache.documents()).toEqual([])
  })

  it("reads again offline from what it saved", async () => {
    server.put(book("1", 2, "Offline text."))
    await saveDocumentText(cache, "1")
    server.offline = true
    const held = await cache.content("1")
    expect(sectionsOf(held!).map((s) => s.content)).toEqual(["Offline text.", "Offline text."])
    await expect(saveDocumentText(cache, "1")).rejects.toSatisfy(isUnreachable)
  })

  it("asks by ETag, keeps an unchanged copy and replaces a changed one", async () => {
    server.put(book("1", 1, "First."))
    await saveDocumentText(cache, "1")

    server.requests = []
    const again = await saveDocumentText(cache, "1")
    // The text's one window, by its ETag, and the figure list beside it.
    expect(server.requests.map((r) => r.path)).toEqual(["/sections/1/content", "/documents/1/images"])
    expect(server.requests[0].ifNoneMatch).not.toBeNull()
    expect(sectionsOf(again)[0].content).toBe("First.")

    server.docs.get("1")!.sections[0].text = "Second."
    const changed = await saveDocumentText(cache, "1")
    expect(sectionsOf(changed)[0].content).toBe("Second.")
    expect(sectionsOf((await cache.content("1"))!)[0].content).toBe("Second.")
  })
})

describe("saveDocumentImages", () => {
  const ARTICLE_IMAGE = "/images/local/1/fig.png"
  const BOOK_IMAGE = "/documents/1/asset/OEBPS/cover.jpg"
  const illustrated =
    "![Figure](__LUMINARY_IMG__/1/fig.png)\n\n" +
    '<img alt="cover" src="./OEBPS/cover.jpg">\n\n' +
    "![Elsewhere](https://example.org/x.png)"

  async function savedWith(text: string) {
    server.put({ id: "1", title: "Book 1", sections: [{ id: "1-s0", text }] })
    await syncLibrary(cache, ORIGIN)
    return saveDocumentImages(cache, await saveDocumentText(cache, "1"))
  }

  const heldPaths = async (id = "1") => [...(await cache.imagePaths(id))].sort()

  beforeEach(() => {
    server.files.set(ARTICLE_IMAGE, { type: "image/png", body: "png-bytes" })
    server.files.set(BOOK_IMAGE, { type: "image/jpeg", body: "jpg-bytes" })
  })

  it("saves the server's images the text names, in both forms, and leaves other sites alone", async () => {
    expect(await savedWith(illustrated)).toBe(0)
    expect(await heldPaths()).toEqual([BOOK_IMAGE, ARTICLE_IMAGE])
    expect(server.requests.some((r) => r.path.includes("example.org"))).toBe(false)

    server.offline = true
    const [image] = (await cache.images("1")).filter((i) => i.path === ARTICLE_IMAGE)
    expect(image.type).toBe("image/png")
    expect(new TextDecoder().decode(image.bytes)).toBe("png-bytes")
  })

  it("fetches a held image once, and drops one the text stopped naming", async () => {
    await savedWith(illustrated)
    server.requests = []
    await saveDocumentImages(cache, await saveDocumentText(cache, "1"))
    expect(server.requests.filter((r) => r.path === ARTICLE_IMAGE)).toHaveLength(0)

    server.docs.get("1")!.sections[0].text = "![Figure](__LUMINARY_IMG__/1/fig.png)"
    await saveDocumentImages(cache, await saveDocumentText(cache, "1"))
    expect(await heldPaths()).toEqual([ARTICLE_IMAGE])
  })

  it("counts an image the server could not send, or sent as something else", async () => {
    server.files.delete(BOOK_IMAGE)
    server.files.set(ARTICLE_IMAGE, { type: "text/html", body: "<html>" })
    expect(await savedWith(illustrated)).toBe(2)
    expect(await heldPaths()).toEqual([])
  })

  it("passes a revoked pairing up instead of counting it as missing", async () => {
    server.put({ id: "1", title: "Book 1", sections: [{ id: "1-s0", text: illustrated }] })
    await syncLibrary(cache, ORIGIN)
    const content = await saveDocumentText(cache, "1")
    server.revoked = true
    await expect(saveDocumentImages(cache, content)).rejects.toSatisfy(isRevoked)
  })

  it("forgets a document's images with the document, and all of them on clear", async () => {
    await savedWith(illustrated)
    server.put(book("2", 1, "![Figure](__LUMINARY_IMG__/2/fig.png)"))
    server.files.set("/images/local/2/fig.png", { type: "image/png", body: "two" })
    await syncLibrary(cache, ORIGIN)
    await saveDocumentImages(cache, await saveDocumentText(cache, "2"))

    server.remove("1")
    await syncLibrary(cache, ORIGIN)
    expect(await heldPaths("1")).toEqual([])
    expect(await heldPaths("2")).toEqual(["/images/local/2/fig.png"])

    server.epoch = "e2"
    server.docs.delete("2")
    await syncLibrary(cache, ORIGIN)
    expect(await heldPaths("2")).toEqual([])

    server.put(book("3", 1, "![Figure](__LUMINARY_IMG__/3/fig.png)"))
    server.files.set("/images/local/3/fig.png", { type: "image/png", body: "three" })
    await syncLibrary(cache, ORIGIN)
    await saveDocumentImages(cache, await saveDocumentText(cache, "3"))
    await cache.clear()
    expect(await heldPaths("3")).toEqual([])
  })
})

function figure(id: string, documentId = "1"): DocumentFigure {
  return {
    id,
    document_id: documentId,
    chunk_id: null,
    section_id: `${documentId}-s0`,
    page: 0,
    path: `images/${documentId}/${id}.png`,
    width: 10,
    height: 10,
    content_hash: id,
    image_type: null,
    description: `Figure ${id}`,
    created_at: "2026-12-27T00:00:00Z",
  }
}

describe("a document's figures", () => {
  it("keeps every figure the server lists, past its first page, and saves each one's bytes", async () => {
    const many = Array.from({ length: 205 }, (_, i) => figure(`f${i}`))
    server.put(book("1"))
    server.figures.set("1", many)
    for (const f of many) server.files.set(`/images/${f.id}/raw`, { type: "image/png", body: f.id })
    await syncLibrary(cache, ORIGIN)

    const content = await saveDocumentText(cache, "1")
    expect(content.figures).toHaveLength(205)
    expect(server.requests.filter((r) => r.path === "/documents/1/images")).toHaveLength(2)
    expect(await saveDocumentImages(cache, content)).toBe(0)
    expect((await cache.imagePaths("1")).size).toBe(205)

    // Offline the reader still has them, list and bytes.
    server.offline = true
    expect((await cache.content("1"))?.figures).toHaveLength(205)
  })

  it("opens the text with the figures it had when the server cannot list them", async () => {
    server.put(book("1"))
    server.figures.set("1", [figure("a")])
    await syncLibrary(cache, ORIGIN)
    await saveDocumentText(cache, "1")

    server.figuresFail = true
    const again = await saveDocumentText(cache, "1")
    expect(again.figures?.map((f) => f.id)).toEqual(["a"])
  })

  it("drops a figure's bytes when the document no longer has it", async () => {
    server.put(book("1"))
    server.figures.set("1", [figure("a"), figure("b")])
    server.files.set("/images/a/raw", { type: "image/png", body: "a" })
    server.files.set("/images/b/raw", { type: "image/png", body: "b" })
    await syncLibrary(cache, ORIGIN)
    await saveDocumentImages(cache, await saveDocumentText(cache, "1"))

    server.figures.set("1", [figure("b")])
    await saveDocumentImages(cache, await saveDocumentText(cache, "1"))
    expect([...(await cache.imagePaths("1"))]).toEqual(["/images/b/raw"])
  })
})

describe("saveNoteImages", () => {
  const PASTED = "/images/local/notes/pasted.png"
  const SKETCH = "/images/local/notes/sketch.svg"

  const held = async () => [...(await cache.imagePaths(NOTE_IMAGES))].sort()

  beforeEach(() => {
    server.files.set(PASTED, { type: "image/png", body: "png" })
    server.files.set(SKETCH, { type: "image/svg+xml", body: "<svg/>" })
  })

  it("saves the images every note names, so a note shows them offline", async () => {
    server.notes = [
      note("n1", "Text\n\n![shot|medium](__LUMINARY_IMG__/notes/pasted.png)"),
      note(
        "n2",
        "![Sketch|large](__LUMINARY_IMG__/notes/sketch.svg)\n<!-- luminary:excalidraw=__LUMINARY_IMG__/notes/sketch.excalidraw.json -->",
      ),
    ]
    await syncLibrary(cache, ORIGIN)
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 0, changed: true })
    expect(await held()).toEqual([PASTED, SKETCH])
    // The diagram's scene is the desktop's to edit: not an image, never fetched.
    expect(server.requests.some((r) => r.path.endsWith(".excalidraw.json"))).toBe(false)

    server.offline = true
    const [image] = await cache.images(NOTE_IMAGES, [PASTED])
    expect(new TextDecoder().decode(image.bytes)).toBe("png")
  })

  it("fetches nothing again, says nothing changed, and drops one no note names", async () => {
    server.notes = [note("n1", "![a](__LUMINARY_IMG__/notes/pasted.png) ![b](__LUMINARY_IMG__/notes/sketch.svg)")]
    await syncLibrary(cache, ORIGIN)
    await saveNoteImages(cache, ORIGIN)

    server.requests = []
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 0, changed: false })
    expect(server.requests).toEqual([])

    server.epoch = "e2"
    server.notes = [note("n1", "![a](__LUMINARY_IMG__/notes/pasted.png)")]
    await syncLibrary(cache, ORIGIN)
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 0, changed: true })
    expect(await held()).toEqual([PASTED])
  })

  it("asks for an image the server does not have once an hour, not at every sync", async () => {
    const LOST = "/images/local/notes/lost.png"
    server.notes = [note("n1", "![a](__LUMINARY_IMG__/notes/lost.png)")]
    await syncLibrary(cache, ORIGIN)
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 1, changed: false })

    server.requests = []
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 1, changed: false })
    expect(server.requests).toEqual([])

    server.files.set(LOST, { type: "image/png", body: "png" })
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now + MISS_RETRY_MS)
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 0, changed: true })
    expect(await held()).toEqual([LOST])
    vi.restoreAllMocks()
  })

  it("keeps an image an unsent edit still names", async () => {
    server.notes = [note("n1", "![a](__LUMINARY_IMG__/notes/pasted.png)")]
    await syncLibrary(cache, ORIGIN)
    await saveNoteImages(cache, ORIGIN)
    const draft = { content: "Edited\n![a](__LUMINARY_IMG__/notes/pasted.png)", title: null, documentId: null, sectionId: null }
    await cache.commitOutbox({
      put: [
        {
          server: ORIGIN,
          key: "k1",
          op: "update",
          noteId: "n1",
          baseRev: 1,
          draft,
          attempted: false,
          queuedAt: "2026-12-27T00:00:00Z",
          error: null,
        },
      ],
    })

    server.epoch = "e2"
    server.notes = [note("n1", "Image removed on the desktop")]
    await syncLibrary(cache, ORIGIN)
    await saveNoteImages(cache, ORIGIN)
    expect(await held()).toEqual([PASTED])
  })

  it("leaves a note's relative paths and other sites alone, and counts what the server lost", async () => {
    server.notes = [
      note("n1", "![x](diagram.png) ![gone](__LUMINARY_IMG__/notes/deleted.png) ![w](https://example.org/a.png)"),
    ]
    await syncLibrary(cache, ORIGIN)
    server.requests = []
    expect(await saveNoteImages(cache, ORIGIN)).toEqual({ missing: 1, changed: false })
    expect(server.requests.map((r) => r.path)).toEqual(["/images/local/notes/deleted.png"])
  })

  it("passes a revoked pairing up", async () => {
    server.notes = [note("n1", "![a](__LUMINARY_IMG__/notes/pasted.png)")]
    await syncLibrary(cache, ORIGIN)
    server.revoked = true
    await expect(saveNoteImages(cache, ORIGIN)).rejects.toSatisfy(isRevoked)
  })
})

describe("keepOnPhone", () => {
  const ALL: KeepChoices = { favorites: true, recent: true }
  const contentRequests = () => server.requests.filter((r) => r.path.endsWith("/content")).length

  async function keepAfterSync(choices = ALL) {
    const synced = await syncLibrary(cache, ORIGIN)
    const kept = keptDocuments(await cache.documents(), await cache.openedTimes(), choices)
    return keepOnPhone(cache, kept, synced)
  }

  it("saves a favorite starred on the computer without it being opened here, images too", async () => {
    server.put({ ...book("1", 1, "![Figure](__LUMINARY_IMG__/1/fig.png)"), favorite: true })
    server.put(book("2"))
    server.files.set("/images/local/1/fig.png", { type: "image/png", body: "png" })
    await keepAfterSync()
    expect([...(await cache.savedIds())]).toEqual(["1"])
    expect((await cache.images("1")).map((i) => i.path)).toEqual(["/images/local/1/fig.png"])
  })

  it("keeps the recently opened row current, and neither when both are turned off", async () => {
    server.put(book("1"))
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    await cache.markOpened("2")
    await keepAfterSync({ favorites: true, recent: false })
    expect(await cache.savedIds()).toEqual(new Set())
    await keepAfterSync()
    expect([...(await cache.savedIds())]).toEqual(["2"])
  })

  it("asks again only for a kept document the feed names, once it was checked this session", async () => {
    server.put({ ...book("1"), favorite: true })
    server.put({ ...book("2"), favorite: true })
    await keepAfterSync()
    server.requests = []
    await keepAfterSync()
    expect(contentRequests()).toBe(0)

    server.put({ ...book("2", 1, "Re-imported."), favorite: true })
    server.requests = []
    await keepAfterSync()
    expect(server.requests.filter((r) => r.path.endsWith("/content")).map((r) => r.path)).toEqual(["/sections/2/content"])
    expect(sectionsOf((await cache.content("2"))!)[0].content).toBe("Re-imported.")
  })

  it("leaves a document still importing, and one the server cannot send, for later", async () => {
    server.put({ ...book("1"), favorite: true, stage: "parsing" })
    server.put({ ...book("2"), favorite: true })
    server.put({ ...book("3"), favorite: true })
    server.broken.add("2")
    await keepAfterSync()
    expect([...(await cache.savedIds())]).toEqual(["3"])
  })

  it("stops at a lost connection and passes it up", async () => {
    server.put({ ...book("1"), favorite: true })
    const synced = await syncLibrary(cache, ORIGIN)
    const kept = keptDocuments(await cache.documents(), await cache.openedTimes(), ALL)
    server.offline = true
    await expect(keepOnPhone(cache, kept, synced)).rejects.toSatisfy(isUnreachable)
  })
})

describe("the library's tiles", () => {
  const coverOf = async (id: string) => (await cache.covers([id]))[0]

  it("keeps the computer's favorites and page counts", async () => {
    server.put({ ...book("1"), favorite: true })
    server.put(book("2"))
    await syncLibrary(cache, ORIGIN)
    const docs = await cache.documents()
    expect(docs.map((d) => [d.id, d.favorite, d.pageCount])).toEqual([
      ["2", false, 3],
      ["1", true, 3],
    ])
  })

  it("stars on the server and on the phone at once, and the feed agrees after", async () => {
    server.put(book("1"))
    await syncLibrary(cache, ORIGIN)
    const [doc] = await cache.documents()
    await setFavorite(cache, doc, true)
    expect(server.docs.get("1")!.favorite).toBe(true)
    expect((await cache.documents())[0].favorite).toBe(true)
    await syncLibrary(cache, ORIGIN)
    expect((await cache.documents())[0].favorite).toBe(true)

    // A document gone since is the server's answer to show; a missing route means an old server.
    await expect(setFavorite(cache, { ...doc, id: "9" }, true)).rejects.not.toSatisfy(isOlderServer)
    server.routeless = true
    await expect(setFavorite(cache, doc, false)).rejects.toSatisfy(isOlderServer)
    server.routeless = false

    server.offline = true
    await expect(setFavorite(cache, doc, false)).rejects.toSatisfy(isUnreachable)
    expect((await cache.documents())[0].favorite).toBe(true)
  })

  it("saves each cover once, notes a document with none, and asks again for one that failed", async () => {
    server.put(book("1"))
    server.put(book("2"))
    server.put(book("3"))
    server.files.set("/documents/1/cover", { type: "image/webp", body: "cover" })
    server.noCover.add("2")
    await syncLibrary(cache, ORIGIN)
    expect(await saveCovers(cache, await cache.documents())).toBe(true)
    expect(new TextDecoder().decode((await coverOf("1")).bytes!)).toBe("cover")
    expect((await coverOf("2")).bytes).toBeNull()
    expect(await coverOf("3")).toBeUndefined()

    server.requests = []
    expect(await saveCovers(cache, await cache.documents())).toBe(false)
    expect(server.requests.map((r) => r.path)).toEqual(["/documents/3/cover"])
  })

  it("asks again for the cover of a document that finished importing", async () => {
    server.put({ ...book("1"), stage: "parsing" })
    server.noCover.add("1")
    await syncLibrary(cache, ORIGIN)
    await saveCovers(cache, await cache.documents())
    expect((await coverOf("1")).bytes).toBeNull()

    server.noCover.delete("1")
    server.files.set("/documents/1/cover", { type: "image/png", body: "done" })
    server.put({ ...book("1"), stage: "complete" })
    await syncLibrary(cache, ORIGIN)
    expect(await saveCovers(cache, await cache.documents())).toBe(true)
    expect((await coverOf("1")).bytes).not.toBeNull()
  })

  it("passes a revoked pairing up", async () => {
    server.put(book("1"))
    await syncLibrary(cache, ORIGIN)
    server.revoked = true
    await expect(saveCovers(cache, await cache.documents())).rejects.toSatisfy(isRevoked)
  })

  it("remembers what was opened last, and forgets a document's cover and time with it", async () => {
    for (const id of ["1", "2", "3"]) {
      server.put(book(id))
      server.files.set(`/documents/${id}/cover`, { type: "image/png", body: id })
    }
    await syncLibrary(cache, ORIGIN)
    await saveCovers(cache, await cache.documents())
    await cache.markOpened("1", "2026-12-27T10:00:00Z")
    await cache.markOpened("2", "2026-12-27T11:00:00Z")
    await cache.markOpened("3", "2026-12-27T09:00:00Z")
    expect([...(await cache.openedTimes()).keys()].sort()).toEqual(["1", "2", "3"])

    server.remove("1")
    await syncLibrary(cache, ORIGIN)
    expect([...(await cache.openedTimes()).keys()].sort()).toEqual(["2", "3"])
    expect(await coverOf("1")).toBeUndefined()

    // A resync lists the library whole: a document gone from it goes, saved or not.
    server.epoch = "e2"
    server.docs.delete("2")
    await syncLibrary(cache, ORIGIN)
    expect([...(await cache.openedTimes()).keys()]).toEqual(["3"])
    expect(await coverOf("2")).toBeUndefined()
    expect(await coverOf("3")).toBeDefined()

    await cache.clear()
    expect(await cache.openedTimes()).toEqual(new Map())
    expect(await coverOf("3")).toBeUndefined()
  })

  it("lists the library whole after upgrading from a version without favorites", async () => {
    cache.close()
    globalThis.indexedDB = new IDBFactory()
    await new Promise<void>((resolve) => {
      const open = indexedDB.open("luminary-reading", 3)
      open.onupgradeneeded = () => {
        const db = open.result
        db.createObjectStore("documents", { keyPath: "id" })
        db.createObjectStore("content", { keyPath: "documentId" })
        db.createObjectStore("images", { keyPath: ["documentId", "path"] })
        db.createObjectStore("notes", { keyPath: "id" })
        db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true })
        db.createObjectStore("meta").put({ server: ORIGIN, epoch: "e1", next: 5 }, "cursor")
      }
      open.onsuccess = () => {
        open.result.close()
        resolve()
      }
    })
    cache = await ReadingCache.open()
    expect(await cache.cursor()).toBeNull()
    expect(await cache.covers(["1"])).toEqual([])
  })
})
