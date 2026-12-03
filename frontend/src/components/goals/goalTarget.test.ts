import { describe, expect, it } from "vitest"
import { parseTarget } from "./goalTypeMeta"

describe("parseTarget", () => {
  it("treats a blank field as no target", () => {
    expect(parseTarget("  ")).toEqual({ value: null })
  })

  it("accepts a whole number of at least 1", () => {
    expect(parseTarget(" 50 ")).toEqual({ value: 50 })
    expect(parseTarget("1")).toEqual({ value: 1 })
  })

  it.each(["0", "-3", "2.5", "abc", "Infinity"])("refuses %s", (raw) => {
    expect(parseTarget(raw)).toHaveProperty("error")
  })
})
