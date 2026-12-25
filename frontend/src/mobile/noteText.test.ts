import { describe, expect, it } from "vitest"

import { noteSummary, shortDate } from "./noteText"

describe("noteSummary", () => {
  it("shows a titled note's first line under its title", () => {
    expect(noteSummary({ title: "Groceries", content: "- [ ] milk\n- [ ] eggs" })).toEqual({
      label: "Groceries",
      preview: "milk",
    })
  })

  it("takes an untitled note's label from its first line, without markup", () => {
    expect(noteSummary({ title: null, content: "## On **chapter 3**\n\nSee [the map](https://x.test)" })).toEqual({
      label: "On chapter 3",
      preview: "See the map",
    })
  })

  it("says Untitled for a note with no text", () => {
    expect(noteSummary({ title: "  ", content: "\n" })).toEqual({ label: "Untitled", preview: "" })
  })
})

describe("shortDate", () => {
  const now = new Date(2026, 11, 25, 18, 0)

  it("gives the time for today and the day otherwise", () => {
    expect(shortDate(new Date(2026, 11, 25, 9, 5).toISOString(), now)).toMatch(/9.05/)
    expect(shortDate(new Date(2026, 11, 2).toISOString(), now)).toMatch(/2/)
    expect(shortDate(new Date(2026, 11, 2).toISOString(), now)).not.toMatch(/2026/)
    expect(shortDate(new Date(2025, 0, 3).toISOString(), now)).toMatch(/2025/)
  })

  it("is empty for a date it cannot read", () => {
    expect(shortDate("not a date", now)).toBe("")
  })
})
