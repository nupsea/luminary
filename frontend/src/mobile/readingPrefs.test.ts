import { describe, expect, it } from "vitest"

import { parsePrefs } from "./readingPrefs"

describe("parsePrefs", () => {
  it("reads a saved choice", () => {
    expect(parsePrefs('{"size":"xl","page":"paper"}')).toEqual({ size: "xl", page: "paper" })
  })

  it("falls back per field on anything it does not know", () => {
    expect(parsePrefs('{"size":"huge","page":"dark"}')).toEqual({ size: "m", page: "dark" })
    expect(parsePrefs('{"size":"s","page":"neon"}')).toEqual({ size: "s", page: "system" })
  })

  it("falls back on nothing saved or unreadable", () => {
    expect(parsePrefs(null)).toEqual({ size: "m", page: "system" })
    expect(parsePrefs("{oops")).toEqual({ size: "m", page: "system" })
  })
})
