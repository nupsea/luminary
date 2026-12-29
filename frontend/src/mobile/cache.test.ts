import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ReadingCache } from "./cache"

const ORIGIN = "https://mac.tail1234.ts.net"

/** A store as the build of *version* left it, with one unsent note in its outbox when it had one. */
function storeAt(version: number, extra: (db: IDBDatabase) => void = () => {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("luminary-reading", version)
    open.onupgradeneeded = () => {
      const db = open.result
      db.createObjectStore("documents", { keyPath: "id" })
      db.createObjectStore("content", { keyPath: "documentId" })
      db.createObjectStore("meta")
      if (version >= 2) db.createObjectStore("images", { keyPath: ["documentId", "path"] })
      if (version >= 3) {
        db.createObjectStore("notes", { keyPath: "id" })
        db.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true }).put({
          server: ORIGIN,
          key: "k1",
          op: "create",
          noteId: "local:1",
          baseRev: null,
          draft: { content: "Written offline", title: null, documentId: null, sectionId: null },
          attempted: false,
          queuedAt: "2026-12-01T00:00:00Z",
          error: null,
        })
      }
      if (version >= 4) db.createObjectStore("covers", { keyPath: "documentId" })
      extra(db)
    }
    open.onsuccess = () => {
      open.result.close()
      resolve()
    }
    open.onerror = () => reject(open.error)
  })
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  vi.stubGlobal("IDBKeyRange", IDBKeyRange)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("the phone's store across builds", () => {
  it.each([3, 4])("keeps the notes not yet sent when a build of store %i is updated", async (version) => {
    await storeAt(version)
    const cache = await ReadingCache.open()
    expect((await cache.outbox()).map((e) => e.draft?.content)).toEqual(["Written offline"])
    expect(await cache.shelfCards()).toEqual(new Map())
    expect(await cache.reviews()).toEqual([])
    cache.close()
  })

  it("opens a store a newer build made, so an older build still reads what it saved", async () => {
    await storeAt(9, (db) => {
      db.createObjectStore("cards", { keyPath: "id" })
      db.createObjectStore("shelfCards", { keyPath: "shelf" })
      db.createObjectStore("reviews", { keyPath: "seq", autoIncrement: true })
      db.createObjectStore("something-new")
    })
    const cache = await ReadingCache.open()
    expect((await cache.outbox()).map((e) => e.key)).toEqual(["k1"])
    cache.close()
  })

  it("says what is missing rather than failing later, when a newer store lacks one this build reads", async () => {
    await storeAt(9)
    await expect(ReadingCache.open()).rejects.toThrow(/lacks cards, shelfCards, reviews/)
  })

  it("lets go of version 5's whole-library cards but keeps the reviews not yet sent", async () => {
    await storeAt(5, (db) => {
      db.createObjectStore("cards", { keyPath: "id" }).put({ id: "c1", question: "q", answer: "a", order: 0 })
      const reviews = db.createObjectStore("reviews", { keyPath: "seq", autoIncrement: true })
      reviews.put({ server: ORIGIN, key: "r1", cardId: "c1" })
    })
    const cache = await ReadingCache.open()
    expect(await cache.shelfCards()).toEqual(new Map())
    expect((await cache.reviews()).map((r) => r.key)).toEqual(["r1"])
    expect((await cache.outbox()).map((e) => e.key)).toEqual(["k1"])
    cache.close()
  })
})
