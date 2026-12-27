import { describe, expect, it } from "vitest"

import type { CachedDocument } from "./cache"
import { favoritesOf, loadShelfPrefs, recentlyOpened, shelve, tileLine } from "./shelf"

function doc(id: string, title: string, extra: Partial<CachedDocument> = {}): CachedDocument {
  return {
    id,
    title,
    kind: "book",
    format: "pdf",
    stage: "complete",
    wordCount: 0,
    createdAt: `2026-12-${id.padStart(2, "0")}T00:00:00Z`,
    ...extra,
  }
}

// Newest first, as the cache lists them.
const docs = [
  doc("4", "zebra notes", { favorite: true }),
  doc("3", "Algebra 10"),
  doc("2", "algebra 2", { favorite: true }),
  doc("1", "Biology"),
]
const opened = new Map([
  ["1", "2026-12-27T09:00:00Z"],
  ["3", "2026-12-27T11:00:00Z"],
])
const ids = (list: CachedDocument[]) => list.map((d) => d.id)
const base = { shelf: "all" as const, sort: "added" as const, query: "", saved: new Set<string>(), opened }

describe("the phone's shelves", () => {
  it("lists what was opened, last opened first, and no more than it holds", () => {
    expect(ids(recentlyOpened(docs, opened))).toEqual(["3", "1"])
    expect(ids(recentlyOpened(docs, opened, 1))).toEqual(["3"])
  })

  it("keeps the starred ones, and a row saved before stars counts as not starred", () => {
    expect(ids(favoritesOf(docs))).toEqual(["4", "2"])
  })

  it("narrows by shelf and by search, case aside", () => {
    expect(ids(shelve(docs, { ...base, shelf: "favorites" }))).toEqual(["4", "2"])
    expect(ids(shelve(docs, { ...base, shelf: "phone", saved: new Set(["1", "2"]) }))).toEqual(["2", "1"])
    expect(ids(shelve(docs, { ...base, query: " ALGEBRA " }))).toEqual(["3", "2"])
    expect(ids(shelve(docs, { ...base, shelf: "favorites", query: "algebra" }))).toEqual(["2"])
  })

  it("sorts by title as people read numbers, and by last opened with the rest after", () => {
    expect(ids(shelve(docs, { ...base, sort: "title" }))).toEqual(["2", "3", "1", "4"])
    expect(ids(shelve(docs, { ...base, sort: "opened" }))).toEqual(["3", "1", "4", "2"])
    expect(ids(docs)).toEqual(["4", "3", "2", "1"])
  })

  it("says what a document is and how long", () => {
    expect(tileLine(doc("1", "x", { pageCount: 12 }), "Book")).toBe("Book · 12 pages")
    expect(tileLine(doc("1", "x", { pageCount: 1 }), "Book")).toBe("Book · 1 page")
    expect(tileLine(doc("1", "x", { wordCount: 1200 }), "Paper")).toBe("Paper · 1,200 words")
    expect(tileLine(doc("1", "x"), "Notes")).toBe("Notes")
  })

  it("reads back its layout and sort, and falls back on anything else", () => {
    const stored = (value: string | null) => ({ getItem: () => value })
    expect(loadShelfPrefs(stored('{"layout":"list","sort":"title"}'))).toEqual({ layout: "list", sort: "title" })
    expect(loadShelfPrefs(stored('{"layout":"tiles","sort":"size"}'))).toEqual({ layout: "grid", sort: "added" })
    expect(loadShelfPrefs(stored("not json"))).toEqual({ layout: "grid", sort: "added" })
    expect(loadShelfPrefs(stored(null))).toEqual({ layout: "grid", sort: "added" })
  })
})
