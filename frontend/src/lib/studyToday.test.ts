import { describe, expect, it } from "vitest"

import {
  type ShelfItem,
  daysStudied,
  doneToday,
  finishLine,
  heldText,
  libraryTotals,
  localIsoDate,
  maturePct,
} from "./studyToday"

const today = new Date(2026, 11, 3, 9, 30)
const day = (date: string, cards_reviewed: number) => ({ date, cards_reviewed, study_time_minutes: 5 })

describe("studyToday", () => {
  it("says how many chapter cards are waiting, in the right number", () => {
    expect(heldText(1)).toBe("1 card waits for its chapter")
    expect(heldText(4)).toBe("4 cards wait for their chapters")
  })

  it("dates a day in local time", () => {
    expect(localIsoDate(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05")
  })

  it("counts today's cards from today's buckets only", () => {
    expect(doneToday([day("2026-12-03", 12), day("2026-12-02", 40)], today)).toBe(12)
    expect(doneToday([], today)).toBe(0)
  })

  it("counts study days in the seven ending today, not the eighth or a day with no cards", () => {
    const history = [
      day("2026-12-03", 4),
      day("2026-11-27", 9), // six days back: in
      day("2026-11-26", 9), // seven days back: out
      day("2026-12-01", 0),
    ]
    expect(daysStudied(history, today)).toBe(2)
  })

  it("draws the finish line from done and still queued", () => {
    expect(finishLine(7, 42)).toEqual({ total: 49, pct: 14 })
    expect(finishLine(0, 0)).toEqual({ total: 0, pct: 0 })
    expect(finishLine(10, 0).pct).toBe(100)
  })

  it("rounds mature share and survives an empty shelf", () => {
    expect(maturePct(3, 1)).toBe(33)
    expect(maturePct(0, 0)).toBe(0)
  })

  it("totals books only, since a collection repeats its books' cards", () => {
    const shelf = (kind: "book" | "collection", cards: number, mature: number): ShelfItem =>
      ({ id: kind + cards, kind, name: "x", cards, due: 0, new: 0, mature, held: 0 })
    expect(libraryTotals([shelf("collection", 10, 5), shelf("book", 10, 5), shelf("book", 6, 1)])).toEqual({
      cards: 16,
      mature: 6,
    })
  })
})
