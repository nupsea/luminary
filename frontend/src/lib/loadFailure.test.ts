import { describe, expect, it } from "vitest"

import { ApiError } from "./apiClient"
import { loadFailureText } from "./loadFailure"

describe("loadFailureText", () => {
  it("shows the reason a running server gave, not 'is it running'", () => {
    const refused = new ApiError(
      401,
      "Unauthorized",
      JSON.stringify({ detail: "This origin is not paired with Luminary. Pair it under Settings > Devices." }),
    )
    expect(loadFailureText(refused, "the library")).toBe(
      "This origin is not paired with Luminary. Pair it under Settings > Devices.",
    )
  })

  it("falls back to a plain message when the server gave no reason", () => {
    expect(loadFailureText(new ApiError(500, "Internal Server Error", ""), "the library")).toBe(
      "Could not load the library.",
    )
  })

  it("reads as unreachable only when nothing answered", () => {
    expect(loadFailureText(new TypeError("Failed to fetch"), "the library")).toMatch(/^Could not reach Luminary/)
  })
})
