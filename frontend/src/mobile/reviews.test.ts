import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configureTransport } from "@/lib/apiClient"

import { ReadingCache } from "./cache"
import { afterRating, dueNow, queueReview, saveShelf, saveStudy, sendReviews, shelfLeft } from "./reviews"
import type { Shelf } from "./studyShelves"
import { isRevoked } from "./sync"

const ORIGIN = "https://mac.tail1234.ts.net"
const OTHER = "https://other.tail1234.ts.net"

interface Taken {
  card: string
  rating: string
  session_id: string
  reviewed_at: string
  client_seq: number
}

const shelf = (kind: Shelf["kind"], id: string, due: number, fresh: number): Shelf => ({
  id,
  kind,
  name: `${kind} ${id}`,
  cards: due + fresh,
  due,
  new: fresh,
  mature: 0,
  held: 0,
})

/** The study routes as the server answers them: shelves, sessions, due cards, idempotent reviews (#451). */
class FakeStudyServer {
  due = [
    {
      id: "c1",
      question: "q1",
      answer: "a1",
      cloze_text: null,
      document_id: "d1",
      section_heading: "One",
      fsrs_state: "review",
    },
    {
      id: "c2",
      question: "q2",
      answer: "a2",
      cloze_text: "x {{y}}",
      document_id: null,
      section_heading: null,
      fsrs_state: "new",
    },
  ]
  shelves = [shelf("book", "d1", 1, 1)]
  /** The query of each due-card request, as the server read it. */
  asked: Record<string, string>[] = []
  cards = new Set(["c1", "c2"])
  taken: Taken[] = []
  sessions: string[] = []
  ended: string[] = []
  keys = new Map<string, { request: string; body: string }>()
  offline = false
  revoked = false
  /** Take this many reviews, then lose each reply: the phone cannot tell they arrived. */
  loseReplies = 0
  refuseSessions = false

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch")
    if (this.revoked) return json({ detail: "revoked" }, 401)
    const url = new URL(String(input))
    const path = url.pathname.replace(/^\/api/, "")
    if ((init?.method ?? "GET") === "GET") {
      if (path === "/study/shelves") return json(url.searchParams.get("with_notes") === "true" ? this.shelves : [])
      if (path === "/study/due") {
        const query = Object.fromEntries(url.searchParams)
        delete query.tz_offset_minutes
        this.asked.push(query)
        return json(this.due)
      }
      return json({ detail: "Not Found" }, 404)
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    if (path === "/study/sessions/start") {
      if (this.refuseSessions) return json({ detail: "Not allowed for this device" }, 403)
      const id = `s${this.sessions.length + 1}`
      this.sessions.push(id)
      return json({ id }, 201)
    }
    const end = path.match(/^\/study\/sessions\/([^/]+)\/end$/)
    if (end) {
      this.ended.push(end[1])
      return json({ session_id: end[1] })
    }
    const review = path.match(/^\/flashcards\/([^/]+)\/review$/)!
    const key = new Headers(init?.headers).get("Idempotency-Key")!
    const request = String(init?.body)
    const held = this.keys.get(key)
    if (held) {
      if (held.request !== request) return json({ detail: "this Idempotency-Key was already used" }, 422)
      return new Response(held.body, { status: 200 })
    }
    if (!this.cards.has(review[1])) return json({ detail: "Flashcard not found" }, 404)
    this.taken.push({ card: review[1], ...(body as Omit<Taken, "card">) })
    const reply = JSON.stringify({ id: review[1] })
    this.keys.set(key, { request, body: reply })
    if (this.loseReplies > 0) {
      this.loseReplies--
      throw new TypeError("The connection was lost")
    }
    return new Response(reply, { status: 200 })
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

let server: FakeStudyServer
let cache: ReadingCache

beforeEach(async () => {
  vi.stubGlobal("window", { location: { origin: "tauri://localhost" } })
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
  server = new FakeStudyServer()
  configureTransport({ baseUrl: `${ORIGIN}/api`, fetch: server.fetch })
  cache = await ReadingCache.open()
})

afterEach(() => {
  cache.close()
  vi.unstubAllGlobals()
})

const saved = async (key = "book:d1") => (await cache.shelfCards()).get(key)
const due = async () => dueNow((await saved())?.cards ?? [], await cache.reviews(), ORIGIN)
const everyShelf = (all: Shelf[]) => all

describe("phone review (#458)", () => {
  it("saves a shelf's cards in the server's order, with what a review shows", async () => {
    await saveStudy(cache, ORIGIN, everyShelf)
    expect((await due()).map((c) => [c.id, c.question, c.clozeText, c.sectionHeading, c.isNew])).toEqual([
      ["c1", "q1", null, "One", false],
      ["c2", "q2", "x {{y}}", null, true],
    ])
    expect((await cache.studyShelves())?.shelves).toEqual(server.shelves)
    expect(server.asked).toEqual([{ document_id: "d1", limit: "40" }])
  })

  it("keeps a review made offline, with its time, and sends it later under one session", async () => {
    await saveStudy(cache, ORIGIN, everyShelf)
    server.offline = true
    await queueReview(cache, ORIGIN, "c1", "good", new Date("2026-12-28T09:00:00Z"))
    await queueReview(cache, ORIGIN, "c2", "again", new Date("2026-12-28T09:01:00Z"))
    expect(await sendReviews(cache, ORIGIN)).toEqual({ sent: 0, notices: [] })
    expect(await due()).toEqual([])
    expect(await cache.reviews()).toHaveLength(2)

    server.offline = false
    expect(await sendReviews(cache, ORIGIN)).toEqual({ sent: 2, notices: [] })
    expect(server.taken.map((t) => [t.card, t.rating, t.session_id, t.reviewed_at])).toEqual([
      ["c1", "good", "s1", "2026-12-28T09:00:00.000Z"],
      ["c2", "again", "s1", "2026-12-28T09:01:00.000Z"],
    ])
    expect(server.taken[0].client_seq).toBeLessThan(server.taken[1].client_seq)
    expect(server.ended).toEqual(["s1"])
    expect(await cache.reviews()).toEqual([])
    expect(await cache.reviewSession(ORIGIN)).toBeNull()
  })

  it("asks again with the same request when a reply is lost, so the review is taken once", async () => {
    await queueReview(cache, ORIGIN, "c1", "hard")
    server.loseReplies = 1
    expect((await sendReviews(cache, ORIGIN)).sent).toBe(0)
    expect(await cache.reviews()).toHaveLength(1)
    expect(await sendReviews(cache, ORIGIN)).toEqual({ sent: 1, notices: [] })
    expect(server.taken).toHaveLength(1)
    expect(server.sessions).toEqual(["s1"])
  })

  it("files later reviews under the session not yet ended, and ends it when it can", async () => {
    await queueReview(cache, ORIGIN, "c1", "good")
    const fetch = server.fetch
    // Reviews go through; the end does not.
    server.fetch = async (input, init) => {
      if (String(input).endsWith("/end")) throw new TypeError("Failed to fetch")
      return fetch(input, init)
    }
    configureTransport({ baseUrl: `${ORIGIN}/api`, fetch: server.fetch })
    await sendReviews(cache, ORIGIN)
    expect(await cache.reviewSession(ORIGIN)).toBe("s1")

    await queueReview(cache, ORIGIN, "c2", "easy")
    configureTransport({ baseUrl: `${ORIGIN}/api`, fetch })
    await sendReviews(cache, ORIGIN)
    expect(server.taken.map((t) => t.session_id)).toEqual(["s1", "s1"])
    expect(server.ended).toEqual(["s1"])
  })

  it("keeps one session open while a sitting is, and ends it after", async () => {
    await queueReview(cache, ORIGIN, "c1", "good")
    await sendReviews(cache, ORIGIN, { end: false })
    await queueReview(cache, ORIGIN, "c2", "good")
    await sendReviews(cache, ORIGIN, { end: false })
    expect(server.sessions).toEqual(["s1"])
    expect(server.ended).toEqual([])
    await sendReviews(cache, ORIGIN)
    expect(server.taken.map((t) => t.session_id)).toEqual(["s1", "s1"])
    expect(server.ended).toEqual(["s1"])
  })

  it("drops a review of a card deleted on the computer, and says so", async () => {
    await queueReview(cache, ORIGIN, "c1", "good")
    await queueReview(cache, ORIGIN, "gone", "good")
    const result = await sendReviews(cache, ORIGIN)
    expect(result.sent).toBe(1)
    expect(result.notices).toEqual([
      "A card you reviewed was deleted on your computer, so that review had nothing to go to.",
    ])
    expect(await cache.reviews()).toEqual([])
  })

  it("keeps every review when the server will not open a session for them", async () => {
    server.refuseSessions = true
    await queueReview(cache, ORIGIN, "c1", "good")
    const result = await sendReviews(cache, ORIGIN)
    expect(result).toEqual({
      sent: 0,
      notices: ["Your computer would not take this phone's reviews yet: Not allowed for this device"],
    })
    expect(await cache.reviews()).toHaveLength(1)
  })

  it("sends only the paired server's reviews, and a revoked pairing keeps them", async () => {
    await queueReview(cache, OTHER, "c1", "good")
    expect(await sendReviews(cache, ORIGIN)).toEqual({ sent: 0, notices: [] })
    expect(server.sessions).toEqual([])

    await queueReview(cache, ORIGIN, "c2", "good")
    server.revoked = true
    await expect(sendReviews(cache, ORIGIN)).rejects.toSatisfy(isRevoked)
    await cache.clear()
    expect((await cache.reviews()).map((r) => r.server).sort()).toEqual([ORIGIN, OTHER].sort())
  })

  it("adds the card stores to a phone that had only notes", async () => {
    cache.close()
    globalThis.indexedDB = new IDBFactory()
    await new Promise<void>((resolve) => {
      const open = indexedDB.open("luminary-reading", 4)
      open.onupgradeneeded = () => {
        const db = open.result
        for (const name of ["documents", "content", "covers", "notes"]) db.createObjectStore(name, { keyPath: "id" })
        db.createObjectStore("images", { keyPath: ["documentId", "path"] })
        db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true })
        db.createObjectStore("meta").put({ server: ORIGIN, epoch: "e1", next: 5 }, "cursor")
      }
      open.onsuccess = () => {
        open.result.close()
        resolve()
      }
    })
    cache = await ReadingCache.open()
    // The library's place in the feed stays: cards are not in it.
    expect(await cache.cursor()).toEqual({ server: ORIGIN, epoch: "e1", next: 5 })
    await saveStudy(cache, ORIGIN, everyShelf)
    expect((await saved())?.cards).toHaveLength(2)
  })
})

describe("a sitting's queue", () => {
  it("moves on after a rating, and brings a card rated Again round at the end", () => {
    expect(afterRating(["a", "b", "c"], "good")).toEqual(["b", "c"])
    expect(afterRating(["a", "b", "c"], "again")).toEqual(["b", "c", "a"])
    expect(afterRating(["a"], "again")).toEqual(["a"])
    expect(afterRating(["a"], "easy")).toEqual([])
  })
})

describe("a sent review", () => {
  it("leaves its card off the phone's due list until the cards are synced again", async () => {
    await saveStudy(cache, ORIGIN, everyShelf)
    await queueReview(cache, ORIGIN, "c1", "good")
    await sendReviews(cache, ORIGIN)
    expect((await due()).map((c) => c.id)).toEqual(["c2"])
    await saveStudy(cache, ORIGIN, everyShelf)
    expect((await due()).map((c) => c.id)).toEqual(["c1", "c2"])
  })
})

describe("the phone's shelves", () => {
  it("lowers a shelf's counts by the cards reviewed here, sent or not, each as review or new", async () => {
    await saveStudy(cache, ORIGIN, everyShelf)
    const counts = async () => {
      const { cards, ...left } = shelfLeft((await saved())!, await cache.reviews(), ORIGIN)
      return { ...left, cards: cards.map((c) => c.id) }
    }
    expect(await counts()).toEqual({ due: 1, new: 1, cards: ["c1", "c2"] })
    server.offline = true
    await queueReview(cache, ORIGIN, "c2", "good")
    expect(await counts()).toEqual({ due: 1, new: 0, cards: ["c1"] })
    server.offline = false
    await queueReview(cache, ORIGIN, "c1", "good")
    await sendReviews(cache, ORIGIN)
    expect(await counts()).toEqual({ due: 0, new: 0, cards: [] })
  })

  it("asks for each kind of shelf by its own scope", async () => {
    server.shelves = [shelf("collection", "c9", 1, 0), shelf("book", "d1", 1, 0), shelf("notes", "notes", 0, 1)]
    await saveStudy(cache, ORIGIN, everyShelf)
    expect(server.asked).toEqual([
      { collection_id: "c9", limit: "40" },
      { document_id: "d1", limit: "40" },
      { notes: "true", limit: "40" },
    ])
  })

  it("keeps only the shelves picked, and lets go of a card no saved shelf holds", async () => {
    server.shelves = [shelf("book", "d1", 1, 1), shelf("book", "d2", 1, 1)]
    await saveStudy(cache, ORIGIN, everyShelf)
    expect([...(await cache.shelfCards()).keys()]).toEqual(["book:d1", "book:d2"])
    await saveStudy(cache, ORIGIN, (all) => all.filter((s) => s.id === "d2"))
    expect([...(await cache.shelfCards()).keys()]).toEqual(["book:d2"])
    await saveStudy(cache, ORIGIN, () => [])
    expect(await cache.shelfCards()).toEqual(new Map())
  })

  it("saves a shelf opened that was not saved, keeping the others", async () => {
    server.shelves = [shelf("book", "d1", 1, 1), shelf("book", "d2", 1, 1)]
    await saveStudy(cache, ORIGIN, (all) => all.slice(0, 1))
    await saveShelf(cache, server.shelves[1])
    expect([...(await cache.shelfCards()).keys()].sort()).toEqual(["book:d1", "book:d2"])
  })

  it("keeps the shelves and cards saved before when the server cannot be reached", async () => {
    await saveStudy(cache, ORIGIN, everyShelf)
    server.offline = true
    await expect(saveStudy(cache, ORIGIN, everyShelf)).rejects.toThrow()
    expect((await due()).map((c) => c.id)).toEqual(["c1", "c2"])
    expect((await cache.studyShelves())?.shelves).toHaveLength(1)
  })
})
