import { describe, expect, it } from "vitest"

import { EditHistory, type Snapshot } from "./editHistory"

const at = (text: string): Snapshot => ({ text, sel: [text.length, text.length] })

describe("EditHistory", () => {
  it("undoes a bar action alone, not the typing before it", () => {
    const h = new EditHistory()
    h.record(at(""), 0, true)
    h.record(at("e"), 100, true)
    h.record(at("eg"), 200, true)
    h.record({ text: "eggs", sel: [0, 4] }, 300, false)
    expect(h.undo(at("**eggs**"))).toEqual({ text: "eggs", sel: [0, 4] })
    expect(h.undo(at("eggs"))).toEqual(at(""))
    expect(h.undo(at(""))).toBeNull()
  })

  it("splits typing at a pause", () => {
    const h = new EditHistory()
    h.record(at(""), 0, true)
    h.record(at("milk"), 2500, true)
    expect(h.undo(at("milk eggs"))).toEqual(at("milk"))
    expect(h.undo(at("milk"))).toEqual(at(""))
  })

  it("starts a new typing step after a bar action", () => {
    const h = new EditHistory()
    h.record(at("a"), 0, false)
    h.record(at("**a**"), 100, true)
    expect(h.undo(at("**a**b"))).toEqual(at("**a**"))
  })

  it("redoes what was undone, and a new change drops the redo", () => {
    const h = new EditHistory()
    h.record(at("a"), 0, false)
    const back = h.undo(at("**a**"))!
    expect(h.redo(back)).toEqual(at("**a**"))
    h.undo(at("**a**"))
    h.record(at("a"), 5000, true)
    expect(h.redo(at("ab"))).toBeNull()
  })
})
