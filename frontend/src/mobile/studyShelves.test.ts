import { describe, expect, it } from "vitest"

import {
  arrangeShelves,
  parseChoices,
  reviewsDue,
  type Shelf,
  shelfKey,
  shelfQuery,
  withHidden,
  withStudied,
} from "./studyShelves"

const shelf = (kind: Shelf["kind"], id: string, due = 1, fresh = 0): Shelf => ({
  id,
  kind,
  name: id,
  cards: due + fresh,
  due,
  new: fresh,
  mature: 0,
  held: 0,
})

const NONE = { hidden: [], studied: {} }
const names = (list: Shelf[]) => list.map((s) => s.id)

describe("the phone's Study shelves", () => {
  it("lists only shelves with something to do, in the server's order by default", () => {
    const all = [shelf("collection", "c1"), shelf("book", "empty", 0, 0), shelf("book", "d1", 0, 3)]
    expect(names(arrangeShelves(all, NONE, new Set()).shown)).toEqual(["c1", "d1"])
  })

  it("puts the shelves last studied here first, then starred books", () => {
    const all = [shelf("collection", "c1"), shelf("book", "d1"), shelf("book", "d2"), shelf("book", "d3")]
    let choices = withStudied(NONE, "book:d3", "2026-12-28T10:00:00Z")
    choices = withStudied(choices, "collection:c1", "2026-12-29T10:00:00Z")
    expect(names(arrangeShelves(all, choices, new Set(["d2"])).shown)).toEqual(["c1", "d3", "d2", "d1"])
  })

  it("puts the reader's notes with the starred books", () => {
    const all = [shelf("collection", "c1"), shelf("book", "d1"), shelf("notes", "notes")]
    expect(names(arrangeShelves(all, NONE, new Set()).shown)).toEqual(["notes", "c1", "d1"])
  })

  it("lists a hidden shelf apart, and brings it back", () => {
    const all = [shelf("book", "d1"), shelf("book", "d2")]
    const hidden = withHidden(NONE, "book:d1", true)
    expect(names(arrangeShelves(all, hidden, new Set()).shown)).toEqual(["d2"])
    expect(names(arrangeShelves(all, hidden, new Set()).hidden)).toEqual(["d1"])
    expect(arrangeShelves(all, withHidden(hidden, "book:d1", false), new Set()).hidden).toEqual([])
  })

  it("keys a collection and a book with one id apart", () => {
    expect(shelfKey(shelf("collection", "x"))).not.toEqual(shelfKey(shelf("book", "x")))
  })

  it("asks for each kind by its own scope", () => {
    expect(shelfQuery(shelf("collection", "c1"))).toEqual({ collection_id: "c1" })
    expect(shelfQuery(shelf("book", "d1"))).toEqual({ document_id: "d1" })
    expect(shelfQuery(shelf("notes", "notes"))).toEqual({ notes: true })
  })

  it("counts reviews due over books and notes, not again over their collections", () => {
    const shown = [shelf("collection", "c1", 5), shelf("book", "d1", 2), shelf("notes", "notes", 3)]
    expect(reviewsDue(shown, (s) => s)).toBe(5)
  })

  it("reads choices saved by any build, and nothing from a broken value", () => {
    expect(parseChoices(null)).toEqual(NONE)
    expect(parseChoices("not json")).toEqual(NONE)
    expect(parseChoices('{"hidden":["book:d1",3],"studied":{"book:d1":"2026-12-29","x":4}}')).toEqual({
      hidden: ["book:d1"],
      studied: { "book:d1": "2026-12-29" },
    })
  })
})
