import { describe, expect, it } from "vitest"

import { hintPassage, isHeld, openingOf } from "./attemptFirst"
import type { ChatMessage } from "./types"

const answer = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "a",
  role: "assistant",
  text: "A log is append-only.",
  held: true,
  ...over,
})

describe("attempt first", () => {
  it("holds only a written answer", () => {
    expect(isHeld(answer())).toBe(true)
    expect(isHeld(answer({ held: false }))).toBe(false)
    expect(isHeld(answer({ role: "user" }))).toBe(false)
    expect(isHeld(answer({ type: "card" }))).toBe(false)
    expect(isHeld(answer({ error: "LLM unavailable" }))).toBe(false)
    expect(isHeld(answer({ not_found: true }))).toBe(false)
  })

  it("hints with the first cited passage that has text", () => {
    const cite = (excerpt: string, section_heading: string) => ({
      document_title: "DDIA",
      section_heading,
      page: 0,
      excerpt,
    })
    expect(hintPassage(answer())).toBeNull()
    expect(hintPassage(answer({ citations: [cite("  ", "Empty"), cite(" A log is a file. ", "Logs")] }))).toEqual({
      heading: "Logs",
      excerpt: "A log is a file.",
    })
  })

  it("hints with the opening of the passage, not the whole of it", () => {
    expect(openingOf(" A log is a file. Appends are fast. ")).toBe("A log is a file.")
    const long = `${"word ".repeat(60)}end.`
    const hint = openingOf(long)
    expect(hint.endsWith("...")).toBe(true)
    expect(hint.length).toBeLessThanOrEqual(203)
    expect(long.startsWith(hint.slice(0, -3))).toBe(true)
  })
})
