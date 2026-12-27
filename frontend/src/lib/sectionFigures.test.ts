import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { configureTransport } from "@/lib/apiClient"

import { type DocumentFigure, fetchDocumentFigures, figuresBySection } from "./sectionFigures"

function figure(id: string, extra: Partial<DocumentFigure> = {}): DocumentFigure {
  return {
    id,
    document_id: "d1",
    chunk_id: null,
    section_id: null,
    page: 0,
    path: `images/d1/${id}.png`,
    width: 10,
    height: 10,
    content_hash: id,
    image_type: null,
    description: null,
    created_at: "2026-12-27T00:00:00Z",
    ...extra,
  }
}

const ids = (map: Map<string, DocumentFigure[]>) =>
  Object.fromEntries([...map].map(([section, figures]) => [section, figures.map((f) => f.id)]))

describe("figuresBySection", () => {
  it("puts a figure under the section it is bound to", () => {
    const sections = [{ section_id: "s1" }, { section_id: "s2" }]
    expect(ids(figuresBySection(sections, [figure("a", { section_id: "s2" })]))).toEqual({ s2: ["a"] })
  })

  it("places a PDF's figures by page, counting its 0-based page from 1", () => {
    const sections = [
      { section_id: "s1", page_start: 1, page_end: 2 },
      { section_id: "s2", page_start: 3, page_end: 3 },
    ]
    const figures = [figure("p1", { page: 0 }), figure("p3", { page: 2 }), figure("p9", { page: 8 })]
    expect(ids(figuresBySection(sections, figures))).toEqual({ s1: ["p1"], s2: ["p3"] })
  })

  it("places an article's figure by the file its text names, once, under the first section to claim it", () => {
    const sections = [
      { section_id: "s1", content: "The chart is in a.png, as the caption says." },
      { section_id: "s2", content: "Again a.png" },
    ]
    expect(ids(figuresBySection(sections, [figure("a")]))).toEqual({ s1: ["a"] })
  })

  it("leaves out a figure the text already draws, in either form, so it is not shown twice", () => {
    const sections = [
      { section_id: "s1", content: "See ![x](__LUMINARY_IMG__/d1/a.png)", page_start: 1 },
      { section_id: "s2", content: '<img alt="b" src="OEBPS/images/B.PNG">', page_start: 2 },
    ]
    const figures = [
      figure("a", { section_id: "s1" }),
      figure("B", { page: 1 }),
      figure("c", { section_id: "s1" }),
    ]
    expect(ids(figuresBySection(sections, figures))).toEqual({ s1: ["c"] })
  })

  it("places nothing for a document without figures", () => {
    expect(figuresBySection([{ section_id: "s1", page_start: 1 }], []).size).toBe(0)
  })
})

describe("fetchDocumentFigures", () => {
  let asked: string[]

  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "tauri://localhost" } })
    asked = []
    const all = Array.from({ length: 450 }, (_, i) => figure(`f${i}`))
    configureTransport({
      baseUrl: "https://mac.test/api",
      fetch: async (input) => {
        const url = new URL(String(input))
        asked.push(url.search)
        const page = Number(url.searchParams.get("page"))
        const size = Number(url.searchParams.get("page_size"))
        const body = { items: all.slice((page - 1) * size, page * size), total: all.length, page, page_size: size }
        return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
      },
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it("reads every page, where one request gave only the first", async () => {
    const figures = await fetchDocumentFigures("d1")
    expect(figures).toHaveLength(450)
    expect(new Set(figures.map((f) => f.id)).size).toBe(450)
    expect(asked).toHaveLength(3)
  })
})
