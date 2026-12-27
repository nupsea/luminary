import { describe, expect, it } from "vitest"

import { imagePathsIn, imageServerPath, withLocalImages } from "./images"

describe("imageServerPath", () => {
  it("resolves the two forms the server writes, and nothing else", () => {
    expect(imageServerPath("__LUMINARY_IMG__/d1/a.png", "d1")).toBe("/images/local/d1/a.png")
    expect(imageServerPath("./images/b.png", "d1")).toBe("/documents/d1/asset/images/b.png")
    expect(imageServerPath("OEBPS/c.jpg", "d1")).toBe("/documents/d1/asset/OEBPS/c.jpg")
    for (const other of ["https://example.org/x.png", "data:image/png;base64,AA", "blob:abc", "//cdn.test/x.png"]) {
      expect(imageServerPath(other, "d1")).toBeNull()
    }
  })

  it("resolves only Luminary's own images in a note, which has no document to hold the rest", () => {
    expect(imageServerPath("__LUMINARY_IMG__/notes/a.png", null)).toBe("/images/local/notes/a.png")
    expect(imageServerPath("images/b.png", null)).toBeNull()
    expect(withLocalImages("![a](images/b.png) ![c](__LUMINARY_IMG__/notes/c.png)", null, new Map())).toBe(
      "![a](images/b.png) ![c](about:blank)",
    )
  })
})

describe("withLocalImages", () => {
  const urls = new Map([
    ["/images/local/d1/a.png", "blob:one"],
    ["/documents/d1/asset/c.jpg", "blob:two"],
  ])

  it("points held images at their local copy, unsaved ones at nothing, and keeps alt text, titles and other sources", () => {
    const text =
      '![A figure](__LUMINARY_IMG__/d1/a.png "Title") and <img class="x" src="c.jpg"> and ' +
      "![Not held](__LUMINARY_IMG__/d1/z.png) and ![Web](https://example.org/x.png)"
    expect(withLocalImages(text, "d1", urls)).toBe(
      '![A figure](blob:one "Title") and <img class="x" src="blob:two"> and ' +
        "![Not held](about:blank) and ![Web](https://example.org/x.png)",
    )
  })

  it("leaves a link that is not an image alone", () => {
    const text = "[a link](__LUMINARY_IMG__/d1/a.png)"
    expect(withLocalImages(text, "d1", urls)).toBe(text)
    expect(imagePathsIn([text], "d1")).toEqual(new Set())
  })
})
