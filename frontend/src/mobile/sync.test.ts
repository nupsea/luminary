import { IDBFactory } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configureTransport } from "@/lib/apiClient"

import { ReadingCache, type SectionText } from "./cache"
import { CONTENT_PAGE, isRevoked, isUnreachable, saveDocumentText, sectionsOf, syncLibrary } from "./sync"

const ORIGIN = "https://mac.tail1234.ts.net"

interface Doc {
  id: string
  title: string
  sections: { id: string; text: string }[]
}

/** The few routes the phone reads, over an in-memory library with a change log. */
class FakeServer {
  docs = new Map<string, Doc>()
  log: { seq: number; id: string; op: "upsert" | "delete" }[] = []
  epoch = "e1"
  revoked = false
  offline = false
  inlineLimit = 1000
  requests: { path: string; ifNoneMatch: string | null }[] = []

  put(doc: Doc) {
    this.docs.set(doc.id, doc)
    this.record(doc.id, "upsert")
  }

  remove(id: string) {
    this.docs.delete(id)
    this.record(id, "delete")
  }

  private record(id: string, op: "upsert" | "delete") {
    this.log = this.log.filter((c) => c.id !== id)
    this.log.push({ seq: (this.log.at(-1)?.seq ?? 0) + 1, id, op })
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch")
    const url = new URL(String(input))
    const ifNoneMatch = new Headers(init?.headers).get("If-None-Match")
    const path = url.pathname.replace(/^\/api/, "")
    this.requests.push({ path, ifNoneMatch })
    if (this.revoked) return json({ detail: "revoked" }, 401)
    const q = url.searchParams
    if (path === "/changes") return json(this.changes(q))
    if (path === "/documents") {
      const items = [...this.docs.values()].map(docFields)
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
      const all = this.docs.get(window[1])!.sections
      const offset = Number(q.get("offset"))
      const items = all.slice(offset, offset + Number(q.get("limit"))).map((s) => this.item(s, true))
      const body = JSON.stringify({ items, total: all.length, offset, limit: Number(q.get("limit")) })
      const etag = `"${body.length}-${hash(body)}"`
      if (ifNoneMatch === etag) return new Response(null, { status: 304 })
      return new Response(body, { status: 200, headers: { ETag: etag, "Content-Type": "application/json" } })
    }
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
      changes: page.map((c) => ({ seq: c.seq, entity: "document", entity_id: c.id, op: c.op, at: "2026-12-11T00:00:00Z" })),
      next: page.at(-1)?.seq ?? from,
      more: after.length > limit,
      resync,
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
    stage: "complete",
    word_count: 10,
    created_at: `2026-12-${doc.id.padStart(2, "0")}T00:00:00Z`,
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
    expect(server.requests.map((r) => r.path)).toEqual(["/changes", "/documents/3"])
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
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].ifNoneMatch).not.toBeNull()
    expect(sectionsOf(again)[0].content).toBe("First.")

    server.docs.get("1")!.sections[0].text = "Second."
    const changed = await saveDocumentText(cache, "1")
    expect(sectionsOf(changed)[0].content).toBe("Second.")
    expect(sectionsOf((await cache.content("1"))!)[0].content).toBe("Second.")
  })
})
