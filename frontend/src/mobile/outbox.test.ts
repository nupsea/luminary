import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configureTransport } from "@/lib/apiClient"

import { ReadingCache } from "./cache"
import { discard, drainOutbox, heldElsewhere, notesView, queueWrite } from "./outbox"
import { isRevoked, type NoteFields, syncLibrary } from "./sync"

const ORIGIN = "https://mac.tail1234.ts.net"
const OTHER = "https://other.tail1234.ts.net"

/** POST, PATCH and DELETE /notes as the server answers them: idempotency keys and revisions (#451). */
class FakeNotesServer {
  notes = new Map<string, NoteFields>()
  log: { seq: number; id: string; op: "upsert" | "delete" }[] = []
  keys = new Map<string, { request: string; status: number; body: string }>()
  offline = false
  revoked = false
  /** Apply this many writes, then lose each reply: the phone cannot tell they arrived. */
  loseReplies = 0
  refuse: string | null = null
  writes: string[] = []
  seq = 0
  private ids = 0
  private clock = 0

  /** The desktop edits or deletes a note directly. */
  edit(id: string, content: string) {
    const note = this.notes.get(id)!
    this.notes.set(id, { ...note, content, rev: note.rev + 1, updated_at: this.now() })
    this.record(id, "upsert")
  }

  remove(id: string) {
    this.notes.delete(id)
    this.record(id, "delete")
  }

  contents() {
    return [...this.notes.values()].map((n) => n.content).sort()
  }

  private now() {
    return `2026-12-22T00:00:${String(this.clock++).padStart(2, "0")}Z`
  }

  private record(id: string, op: "upsert" | "delete") {
    this.log = this.log.filter((c) => c.id !== id)
    this.log.push({ seq: ++this.seq, id, op })
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch")
    if (this.revoked) return json({ detail: "revoked" }, 401)
    const url = new URL(String(input))
    const path = url.pathname.replace(/^\/api/, "")
    const method = init?.method ?? "GET"
    if (method === "GET") return this.read(path, url.searchParams)
    const key = new Headers(init?.headers).get("Idempotency-Key")
    const request = `${method} ${path}?${url.searchParams} ${String(init?.body ?? "")}`
    const held = key ? this.keys.get(key) : undefined
    if (held) {
      if (held.request !== request) return json({ detail: "this Idempotency-Key was already used" }, 422)
      return new Response(held.body || null, { status: held.status })
    }
    this.writes.push(`${method} ${path}`)
    const res = this.write(method, path, url.searchParams, init?.body ? JSON.parse(String(init.body)) : null)
    if (key && res.status < 300) this.keys.set(key, { request, status: res.status, body: await res.clone().text() })
    if (this.loseReplies > 0) {
      this.loseReplies--
      throw new TypeError("The connection was lost")
    }
    return res
  }

  private read(path: string, q: URLSearchParams): Response {
    if (path === "/changes") {
      const since = Number(q.get("since") ?? 0)
      const after = this.log.filter((c) => c.seq > since)
      return json({
        epoch: "e1",
        changes: after.map((c) => ({ seq: c.seq, entity: "note", entity_id: c.id, op: c.op, at: "" })),
        next: after.at(-1)?.seq ?? since,
        more: false,
        resync: false,
      })
    }
    if (path === "/documents") return json({ items: [], total: 0 })
    if (path === "/notes") return json([...this.notes.values()])
    const one = path.match(/^\/notes\/([^/]+)$/)
    if (one && this.notes.has(one[1])) return json(this.notes.get(one[1]))
    return json({ detail: "not found" }, 404)
  }

  private write(method: string, path: string, q: URLSearchParams, body: Record<string, unknown> | null): Response {
    if (this.refuse) return json({ detail: this.refuse }, 422)
    if (method === "POST" && path === "/notes") {
      const now = this.now()
      const note: NoteFields = {
        id: `n${++this.ids}`,
        document_id: (body!.document_id as string | null) ?? null,
        section_id: (body!.section_id as string | null) ?? null,
        title: (body!.title as string | null) ?? null,
        content: body!.content as string,
        rev: 0,
        created_at: now,
        updated_at: now,
      }
      this.notes.set(note.id, note)
      this.record(note.id, "upsert")
      return json(note, 201)
    }
    const id = path.match(/^\/notes\/([^/]+)$/)![1]
    const note = this.notes.get(id)
    if (!note) return json({ detail: "not found" }, 404)
    const rev = method === "DELETE" ? q.get("rev") : body!.rev
    if (rev !== null && rev !== undefined && Number(rev) !== note.rev) {
      return json({ detail: "changed", note }, 409)
    }
    if (method === "DELETE") {
      this.remove(id)
      return new Response(null, { status: 204 })
    }
    const next = { ...note, content: body!.content as string, rev: note.rev + 1, updated_at: this.now() }
    if ("title" in body!) next.title = body!.title as string
    this.notes.set(id, next)
    this.record(id, "upsert")
    return json(next)
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

const draft = (content: string, extra: Partial<{ title: string; documentId: string; sectionId: string }> = {}) => ({
  content,
  title: extra.title ?? null,
  documentId: extra.documentId ?? null,
  sectionId: extra.sectionId ?? null,
})

let server: FakeNotesServer
let cache: ReadingCache

beforeEach(async () => {
  vi.stubGlobal("window", { location: { origin: "tauri://localhost" } })
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
  server = new FakeNotesServer()
  configureTransport({ baseUrl: `${ORIGIN}/api`, fetch: server.fetch })
  cache = await ReadingCache.open()
})

afterEach(() => {
  cache.close()
  vi.unstubAllGlobals()
})

const view = async () => notesView(await cache.notes(), await cache.outbox(), ORIGIN)

/** The phone as the app runs it: send what is queued, then read the feed. */
async function online() {
  const result = await drainOutbox(cache, ORIGIN)
  await syncLibrary(cache, ORIGIN)
  return result
}

describe("the outbox", () => {
  it("sends notes written offline on reconnect, attached where they were written, after the app restarts", async () => {
    server.offline = true
    await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("On the train.", { documentId: "d1", sectionId: "s3" }) })
    await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("A loose thought.") })
    expect(await drainOutbox(cache, ORIGIN)).toEqual({ sent: 0, notices: [] })
    expect((await view()).map((n) => [n.content, n.unsent])).toEqual([
      ["A loose thought.", true],
      ["On the train.", true],
    ])

    cache.close()
    cache = await ReadingCache.open()
    server.offline = false
    expect((await online()).sent).toBe(2)

    const sent = [...server.notes.values()].find((n) => n.content === "On the train.")!
    expect([sent.document_id, sent.section_id]).toEqual(["d1", "s3"])
    expect(await cache.outbox()).toEqual([])
    expect((await view()).every((n) => !n.unsent && !n.id.startsWith("local:"))).toBe(true)
  })

  it("loses no note and doubles none when every reply is lost mid-drain", async () => {
    for (const text of ["one", "two", "three"]) {
      await queueWrite(cache, ORIGIN, { kind: "create", draft: draft(text) })
    }
    server.loseReplies = 3
    // Each attempt reaches the server and loses its reply; the next drain asks again by key.
    for (let i = 0; i < 4; i++) await drainOutbox(cache, ORIGIN)
    await syncLibrary(cache, ORIGIN)

    expect(server.contents()).toEqual(["one", "three", "two"])
    expect(server.writes.filter((w) => w === "POST /notes")).toHaveLength(3)
    expect(await cache.outbox()).toEqual([])
    expect((await view()).map((n) => n.content).sort()).toEqual(["one", "three", "two"])
  })

  it("folds edits of an unsent note into its create", async () => {
    const id = await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("draft") })
    await queueWrite(cache, ORIGIN, { kind: "update", noteId: id, baseRev: null, draft: draft("final", { title: "Title" }) })
    await online()
    expect(server.writes).toEqual(["POST /notes"])
    expect([...server.notes.values()].map((n) => [n.title, n.content])).toEqual([["Title", "final"]])
  })

  it("sends an edit made while its create's reply was lost against the revision the create made", async () => {
    const id = await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("v0") })
    server.loseReplies = 1
    await drainOutbox(cache, ORIGIN)
    await queueWrite(cache, ORIGIN, { kind: "update", noteId: id, baseRev: null, draft: draft("v1") })
    await online()
    expect(server.writes).toEqual(["POST /notes", "PATCH /notes/n1"])
    expect(server.contents()).toEqual(["v1"])
    expect(await cache.outbox()).toEqual([])
  })

  it("sends nothing for a note deleted before it was sent", async () => {
    const id = await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("never mind") })
    await queueWrite(cache, ORIGIN, { kind: "delete", noteId: id, baseRev: null })
    await online()
    expect(server.writes).toEqual([])
    expect(await view()).toEqual([])
  })
})

describe("conflicts", () => {
  async function synced(content: string, title?: string) {
    const attached = { documentId: "d1", sectionId: "s1", ...(title ? { title } : {}) }
    await queueWrite(cache, ORIGIN, { kind: "create", draft: draft(content, attached) })
    await online()
    return (await view())[0]
  }

  it("keeps both texts when the desktop and the offline phone edit one note", async () => {
    const note = await synced("v0")
    server.edit(note.id, "desktop edit")
    await queueWrite(cache, ORIGIN, { kind: "update", noteId: note.id, baseRev: note.rev, draft: draft("phone edit") })

    const result = await online()
    expect(server.contents()).toEqual(["desktop edit", "phone edit"])
    const copy = [...server.notes.values()].find((n) => n.content === "phone edit")!
    expect([copy.title, copy.document_id, copy.section_id]).toEqual(["Phone copy", "d1", "s1"])
    expect(result.notices).toHaveLength(1)
    expect((await view()).map((n) => n.content).sort()).toEqual(["desktop edit", "phone edit"])
  })

  it("names the copy after the note when the phone's edit left its title alone", async () => {
    const note = await synced("v0", "Topic")
    server.edit(note.id, "desktop edit")
    await queueWrite(cache, ORIGIN, { kind: "update", noteId: note.id, baseRev: note.rev, draft: draft("phone edit") })
    const result = await online()
    const copy = [...server.notes.values()].find((n) => n.content === "phone edit")!
    expect(copy.title).toBe("Phone copy: Topic")
    expect(result.notices[0]).toMatch(/^"Topic" changed on your computer too/)
  })

  it("keeps a note the phone deleted when the desktop changed it since", async () => {
    const note = await synced("v0")
    server.edit(note.id, "still wanted")
    await queueWrite(cache, ORIGIN, { kind: "delete", noteId: note.id, baseRev: note.rev })
    expect(await view()).toEqual([])

    const result = await online()
    expect(server.contents()).toEqual(["still wanted"])
    expect(result.notices).toEqual(["A note you deleted was changed on your computer, so it was kept."])
    expect((await view()).map((n) => n.content)).toEqual(["still wanted"])
  })

  it("saves the phone's edit of a note deleted on the desktop as a new note", async () => {
    const note = await synced("v0")
    server.remove(note.id)
    await queueWrite(cache, ORIGIN, { kind: "update", noteId: note.id, baseRev: note.rev, draft: draft("rescued") })
    await online()
    expect(server.contents()).toEqual(["rescued"])
  })

  it("deletes a note nobody changed", async () => {
    const note = await synced("v0")
    await queueWrite(cache, ORIGIN, { kind: "delete", noteId: note.id, baseRev: note.rev })
    await online()
    expect(server.notes.size).toBe(0)
    expect(await view()).toEqual([])
  })
})

describe("unsent notes are never cleared silently", () => {
  it("survives a revoked pairing and sends once the same server takes the phone back", async () => {
    await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("kept") })
    server.revoked = true
    await expect(drainOutbox(cache, ORIGIN)).rejects.toSatisfy(isRevoked)
    await cache.clear()
    expect((await view()).map((n) => n.content)).toEqual(["kept"])

    server.revoked = false
    await online()
    expect(server.contents()).toEqual(["kept"])
  })

  it("never sends one server's notes to another, and holds them until discarded", async () => {
    const id = await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("for the Mac") })
    configureTransport({ baseUrl: `${OTHER}/api`, fetch: server.fetch })
    await drainOutbox(cache, OTHER)
    expect(server.writes).toEqual([])
    const held = heldElsewhere(await cache.outbox(), OTHER)
    expect(held.map((e) => e.draft!.content)).toEqual(["for the Mac"])

    await discard(cache, new Set([id]), ORIGIN)
    expect(await cache.outbox()).toEqual([])
  })

  it("holds a note the server refused, and asks again once it is edited", async () => {
    const id = await queueWrite(cache, ORIGIN, { kind: "create", draft: draft("bad") })
    server.refuse = "content is too long"
    await online()
    expect((await view())[0].error).toBe("content is too long")

    server.refuse = null
    await online()
    expect(server.notes.size).toBe(0)

    await queueWrite(cache, ORIGIN, { kind: "update", noteId: id, baseRev: null, draft: draft("good") })
    await online()
    expect(server.contents()).toEqual(["good"])
    expect(await cache.outbox()).toEqual([])
  })
})

describe("notes from the server", () => {
  it("lists notes whole on the first sync, then follows the feed", async () => {
    server.notes.set("n9", { id: "n9", document_id: null, section_id: null, title: null, content: "from the desktop", rev: 0, created_at: "a", updated_at: "a" })
    server.log.push({ seq: ++server.seq, id: "n9", op: "upsert" })
    await syncLibrary(cache, ORIGIN)
    expect((await view()).map((n) => n.content)).toEqual(["from the desktop"])

    server.edit("n9", "edited on the desktop")
    await syncLibrary(cache, ORIGIN)
    expect((await view()).map((n) => n.content)).toEqual(["edited on the desktop"])

    server.remove("n9")
    await syncLibrary(cache, ORIGIN)
    expect(await view()).toEqual([])
  })

  it("lists the library whole after upgrading from a version that skipped notes", async () => {
    cache.close()
    globalThis.indexedDB = new IDBFactory()
    await new Promise<void>((resolve) => {
      const open = indexedDB.open("luminary-reading", 2)
      open.onupgradeneeded = () => {
        const db = open.result
        db.createObjectStore("documents", { keyPath: "id" })
        db.createObjectStore("content", { keyPath: "documentId" })
        db.createObjectStore("images", { keyPath: ["documentId", "path"] })
        db.createObjectStore("meta").put({ server: ORIGIN, epoch: "e1", next: 5 }, "cursor")
      }
      open.onsuccess = () => {
        open.result.close()
        resolve()
      }
    })
    cache = await ReadingCache.open()
    expect(await cache.cursor()).toBeNull()
  })
})
