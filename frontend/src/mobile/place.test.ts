import { IDBFactory, IDBKeyRange } from "fake-indexeddb"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ReadingCache } from "./cache"
import { CHUNK, placeOf, placeOnScreen, READING_LINE, scrollFor, windowAt } from "./place"

describe("placeOf", () => {
  const boxes = [
    { id: "a", top: -900, height: 600 },
    { id: "b", top: -300, height: 800 },
    { id: "c", top: 500, height: 400 },
  ]

  it("names the last section to start above the reading line, and how far into it", () => {
    expect(placeOf(boxes)).toEqual({ sectionId: "b", fraction: (READING_LINE + 300) / 800 })
  })

  it("is the first section, at its start, before the reader has scrolled into it", () => {
    expect(placeOf([{ id: "a", top: 200, height: 600 }])).toEqual({ sectionId: "a", fraction: 0 })
    expect(placeOf([])).toBeNull()
  })

  it("is the section a jump scrolled to, though the scroll rounded it below the line", () => {
    const jumped = [{ id: "a", top: -1800, height: 1920 }, { id: "b", top: READING_LINE + 0.44, height: 900 }]
    expect(placeOf(jumped)).toEqual({ sectionId: "b", fraction: 0 })
    expect(placeOf([jumped[0], { id: "b", top: READING_LINE + 2, height: 900 }])!.sectionId).toBe("a")
  })

  it("scrolls back to the same place it read", () => {
    const place = placeOf(boxes)!
    const b = boxes[1]
    // Scrolled by scrollFor, b's box moves up by that much and the line falls where it was.
    const moved = { ...b, top: b.top - scrollFor(b, place.fraction) }
    expect(placeOf([{ ...moved }])!.fraction).toBeCloseTo(place.fraction)
    expect(moved.top + place.fraction * b.height).toBeCloseTo(READING_LINE)
  })
})

describe("windowAt", () => {
  it("draws a chunk from the section being read, not the whole document", () => {
    expect(windowAt(250, 400)).toEqual({ lo: 250, hi: 250 + CHUNK })
    expect(windowAt(395, 400)).toEqual({ lo: 395, hi: 400 })
    expect(windowAt(0, 3)).toEqual({ lo: 0, hi: 3 })
  })
})

describe("the saved place", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is kept per document and goes when the saved copy does", async () => {
    globalThis.indexedDB = new IDBFactory()
    vi.stubGlobal("IDBKeyRange", IDBKeyRange)
    const cache = await ReadingCache.open()
    await cache.putPlace("d1", { sectionId: "s9", fraction: 0.5 })
    await cache.putPlace("d2", { sectionId: "s1", fraction: 0 })
    expect(await cache.place("d1")).toEqual({ sectionId: "s9", fraction: 0.5 })

    await cache.applyChanges(
      { documents: [], documentDeletes: ["d1"], notes: [], noteDeletes: [] },
      { server: "s", epoch: "e", next: 1 },
    )
    expect(await cache.place("d1")).toBeNull()
    expect(await cache.place("d2")).not.toBeNull()

    await cache.clear()
    expect(await cache.place("d2")).toBeNull()
    cache.close()
  })
})

describe("the place on screen", () => {
  // The sections as the page lays them out: only what placeOnScreen reads of each.
  const root = (boxes: { id: string; top: number; height: number }[]) =>
    ({
      querySelectorAll: () =>
        boxes.map((b) => ({ dataset: { sectionId: b.id }, getBoundingClientRect: () => ({ top: b.top, height: b.height }) })),
    }) as unknown as ParentNode

  it("is the section the reading line crosses, and how far into it", () => {
    const place = placeOnScreen(root([
      { id: "a", top: -900, height: 800 },
      { id: "b", top: -80, height: 400 },
      { id: "c", top: 340, height: 400 },
    ]))
    expect(place).toEqual({ sectionId: "b", fraction: 0.5 })
  })

  it("is nothing before the text is drawn", () => {
    expect(placeOnScreen(null)).toBeNull()
    expect(placeOnScreen(root([]))).toBeNull()
  })
})
