import { describe, expect, it } from "vitest"

import { addMonths, dayAfterKey, formatNoteDate, monthGrid, noteDatesIn, onDay } from "./noteDates"

describe("note dates", () => {
  it("reads back what it writes, for every month, with and without a time", () => {
    for (let month = 0; month < 12; month++) {
      const date = new Date(2027, month, 9, 7, 3)
      const [day] = noteDatesIn(`Met on ${formatNoteDate(date)}.`)
      expect([day.from, day.hasTime, day.date.getMonth(), day.date.getDate()]).toEqual([7, false, month, 9])
      const [timed] = noteDatesIn(formatNoteDate(date, true))
      expect([timed.hasTime, timed.date.getTime()]).toEqual([true, date.getTime()])
    }
  })

  it("finds each date in a line, and nothing in text that only looks like one", () => {
    expect(noteDatesIn("Sat, 2 Jan 2027 to Sun, 3 Jan 2027").map((d) => d.from)).toEqual([0, 19])
    for (const text of ["2027-01-02", "2 Jan 2027", "Sat, 31 Feb 2027", "Sat, 2 Jan 2027, 25:00", "Sat, 2 Jan 20271"])
      expect(noteDatesIn(text), text).toEqual([])
  })

  it("keeps the time when the day changes", () => {
    const moved = onDay(new Date(2027, 0, 31, 21, 55), new Date(2027, 1, 3))
    expect(formatNoteDate(moved, true)).toBe("Wed, 3 Feb 2027, 21:55")
  })
})

describe("the calendar's days", () => {
  it("shows six whole weeks from a Monday, holding the month", () => {
    for (let month = 0; month < 24; month++) {
      const grid = monthGrid(new Date(2027, month, 15))
      const inMonth = grid.filter((d) => d.getMonth() === month % 12)
      expect(grid).toHaveLength(42)
      expect(grid[0].getDay()).toBe(1)
      expect(inMonth).toHaveLength(new Date(2027, month + 1, 0).getDate())
    }
  })

  it("moves by day, week and month, and never skips a short month", () => {
    const day = new Date(2027, 0, 31)
    expect(formatNoteDate(dayAfterKey(day, "ArrowRight")!)).toBe("Mon, 1 Feb 2027")
    expect(formatNoteDate(dayAfterKey(day, "ArrowUp")!)).toBe("Sun, 24 Jan 2027")
    expect(formatNoteDate(dayAfterKey(day, "PageDown")!)).toBe("Sun, 28 Feb 2027")
    expect(formatNoteDate(addMonths(day, -2))).toBe("Mon, 30 Nov 2026")
    expect(dayAfterKey(day, "a")).toBeNull()
  })
})
