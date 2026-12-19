import { describe, expect, it } from "vitest"

import {
  type Chapter,
  chapterEndState,
  chapterIndexAt,
  chapterOpened,
  chapterStatus,
  defaultDrawCount,
  finishedChapter,
  pickChapter,
  stillBefore,
  worthOffering,
} from "./chapterApi"

function chapter(id: string, sections: string[], cards: number, held: number): Chapter {
  return { id, title: id, order: 0, section_ids: sections, page_start: 0, page_end: 0, cards, held, due: 0, mature: 0 }
}

const book = [
  chapter("c1", ["s1", "s2"], 5, 5),
  chapter("c2", ["s3"], 4, 0),
  chapter("c3", ["s4"], 0, 0),
]

describe("chapter end", () => {
  it("finds the chapter from the Read view's section", () => {
    const at = (sectionId: string) => chapterIndexAt(book, { sectionId })
    expect([at("s2"), at("s3"), at("s4"), at("front")]).toEqual([0, 1, 2, undefined])
  })

  it("finds the chapter from the PDF view's page", () => {
    // Pages as a PDF book has them: front matter, chapter 1 at 32-56, a blank 57, chapter 2.
    const pdf = [
      { ...book[0], page_start: 32, page_end: 56 },
      { ...book[1], page_start: 58, page_end: 72 },
      { ...book[2], page_start: 0, page_end: 0 },
    ]
    const at = (page: number) => chapterIndexAt(pdf, { page })
    expect([at(10), at(32), at(56), at(57), at(58), at(72), at(0)]).toEqual([
      undefined, 0, 0, undefined, 1, 1, undefined,
    ])
  })

  it("a chapter ends only when reading moves forward into a later one", () => {
    expect(finishedChapter(book, 0, 1)?.id).toBe("c1")
    expect(finishedChapter(book, 1, 0)).toBeNull()
    expect(finishedChapter(book, 0, 0)).toBeNull()
    expect(finishedChapter(book, 0, undefined)).toBeNull()
  })

  it("arriving in a chapter finishes the one before it", () => {
    expect(finishedChapter(book, undefined, 1)?.id).toBe("c1")
    expect(finishedChapter(book, undefined, 0)).toBeNull()
  })

  it("offers practice only for a chapter with unpractised cards", () => {
    expect(book.map(worthOffering)).toEqual([true, false, false])
  })
})

describe("chapter opened", () => {
  it("is the chapter whose first section reading just reached, unpractised", () => {
    expect(chapterOpened(book, undefined, { sectionId: "s1" })?.id).toBe("c1")
  })

  it("is nothing mid-chapter, within the same chapter, or for a practised chapter", () => {
    expect(chapterOpened(book, undefined, { sectionId: "s2" })).toBeNull() // resumed mid-chapter
    expect(chapterOpened(book, 0, { sectionId: "s1" })).toBeNull() // already here
    expect(chapterOpened(book, 0, { sectionId: "s3" })).toBeNull() // c2 is practised
    expect(chapterOpened(book, 1, { sectionId: "s4" })).toBeNull() // c3 has no questions
    expect(chapterOpened(book, 0, { sectionId: "front" })).toBeNull()
  })

  it("in the PDF view, is the chapter whose first page was reached", () => {
    const pdf = [{ ...book[0], page_start: 32, page_end: 56 }]
    expect(chapterOpened(pdf, undefined, { page: 32 })?.id).toBe("c1")
    expect(chapterOpened(pdf, undefined, { page: 40 })).toBeNull()
  })

  it("is nothing for a chapter partly practised", () => {
    expect(chapterOpened([chapter("c1", ["s1"], 5, 3)], undefined, { sectionId: "s1" })).toBeNull()
  })

  it("a waiting pretest lasts only while the reader is still in its chapter", () => {
    expect(stillBefore(book, { sectionId: "s2" }, "c1")).toBe(true)
    expect(stillBefore(book, { sectionId: "s3" }, "c1")).toBe(false)
    expect(stillBefore(book, { sectionId: "front" }, "c1")).toBe(false)
  })
})

describe("chapter end state", () => {
  const list = (chapters: Chapter[], ask = true) => ({ ask_at_chapter_end: ask, chapters })

  it("waits for a finished chapter's questions, then offers it", () => {
    const before = chapterEndState(list([chapter("c1", [], 0, 0)]), "c1")
    expect(before).toEqual({ offer: null, awaiting: true })
    const after = chapterEndState(list([chapter("c1", [], 5, 5)]), "c1")
    expect(after.offer?.id).toBe("c1")
    expect(after.awaiting).toBe(false)
  })

  it("neither offers nor waits once practised, or when the book says not to ask", () => {
    expect(chapterEndState(list(book), "c2")).toEqual({ offer: null, awaiting: false })
    expect(chapterEndState(list(book, false), "c1")).toEqual({ offer: null, awaiting: false })
    expect(chapterEndState(list(book), null)).toEqual({ offer: null, awaiting: false })
  })
})

describe("random chapter", () => {
  it("never picks a chapter without cards", () => {
    for (const r of [0, 0.5, 0.99]) expect(pickChapter(book, () => r)?.id).not.toBe("c3")
  })

  it("weights unpractised chapters three to one", () => {
    // Weights 3 (c1) and 1 (c2): the first three quarters of the range pick c1.
    expect(pickChapter(book, () => 0.74)?.id).toBe("c1")
    expect(pickChapter(book, () => 0.76)?.id).toBe("c2")
  })

  it("is null when no chapter has cards", () => {
    expect(pickChapter([chapter("x", ["s"], 0, 0)])).toBeNull()
  })
})

describe("chapter practice choice", () => {
  it("starts at ten questions, or the whole chapter when it has fewer", () => {
    expect(defaultDrawCount(chapter("a", [], 23, 23))).toBe(10)
    expect(defaultDrawCount(chapter("b", [], 4, 4))).toBe(4)
  })

  it("says how many questions are new and how many are due", () => {
    const due = (c: Chapter, n: number) => ({ ...c, due: n })
    expect(chapterStatus(chapter("a", [], 0, 0))).toBe("not written yet")
    expect(chapterStatus(chapter("a", [], 23, 23))).toBe("23 new")
    expect(chapterStatus(due(chapter("a", [], 23, 13), 10))).toBe("13 new, 10 due")
    expect(chapterStatus(due(chapter("a", [], 23, 0), 4))).toBe("4 due of 23")
  })
})
