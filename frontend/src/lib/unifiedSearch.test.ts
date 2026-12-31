/**
 * Pure-function tests for the unified search adapters (2D.3).
 */

import { describe, expect, it } from "vitest"

import type { components } from "@/types/api"

import {
  adaptDocumentResults,
  adaptFlashcardResults,
  adaptNoteResults,
  interleaveByRank,
  type SearchKind,
  type UnifiedSearchResult,
} from "./unifiedSearch"

type SearchResponse = components["schemas"]["SearchResponse"]
type NoteSearchResponse = components["schemas"]["NoteSearchResponse"]
type FlashcardSearchResponse = components["schemas"]["FlashcardSearchResponse"]

describe("adaptDocumentResults", () => {
  it("flattens DocumentGroup matches into UnifiedSearchResult rows", () => {
    const out = adaptDocumentResults({
      results: [
        {
          document_id: "doc-1",
          document_title: "The Time Machine",
          kind: "book",
          matches: [
            {
              chunk_id: "c1",
              document_id: "doc-1",
              section_heading: "Chapter 1",
              page: 12,
              text_excerpt: "I was sitting in my drawing-room",
              score: 0.9,
            },
            {
              chunk_id: "c2",
              document_id: "doc-1",
              section_heading: "",
              page: 0,
              text_excerpt: "the Time Traveller began",
              score: 0.4,
            },
          ],
        },
      ],
    } as unknown as SearchResponse)
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      kind: "document",
      id: "c1",
      title: "The Time Machine",
      contentType: "book",
      documentId: "doc-1",
      context: "Chapter 1 · p.12",
    })
    expect(out[1].context).toBe("")
  })
})

describe("adaptNoteResults", () => {
  it("derives a title from the first non-markdown line and trims snippet", () => {
    const out = adaptNoteResults({
      results: [
        {
          note_id: "n1",
          content: "# A heading\nbody text follows",
          tags: ["ml", "python"],
          group_name: null,
          document_id: "doc-1",
          score: 0.8,
          source: "fts",
        },
      ],
    } as unknown as NoteSearchResponse)
    expect(out[0].kind).toBe("note")
    expect(out[0].title).toBe("A heading")
    expect(out[0].context).toBe("ml, python")
    expect(out[0].documentId).toBe("doc-1")
  })

  it("falls back to 'Untitled note' on empty content", () => {
    const out = adaptNoteResults({
      results: [
        { note_id: "n2", content: "", tags: [], group_name: null, document_id: null, score: 0.1, source: "fts" },
      ],
    } as unknown as NoteSearchResponse)
    expect(out[0].title).toBe("Untitled note")
  })
})

describe("adaptFlashcardResults", () => {
  it("maps question/answer into title/snippet and uses a default score", () => {
    const out = adaptFlashcardResults({
      items: [
        {
          id: "f1",
          document_id: "doc-1",
          question: "What is gravity?",
          answer: "A force.",
          flashcard_type: "qa",
        },
      ],
      total: 1,
      page: 1,
      page_size: 10,
    } as unknown as FlashcardSearchResponse)
    expect(out[0]).toMatchObject({
      kind: "flashcard",
      id: "f1",
      title: "What is gravity?",
      snippet: "A force.",
      contentType: "flashcard",
    })
    expect(out[0].score).toBe(0)
  })
})

describe("interleaveByRank", () => {
  const row = (kind: SearchKind, id: string, score: number): UnifiedSearchResult => ({
    kind, key: `${kind}:${id}`, id, title: id, snippet: "", score, documentId: null, context: "", contentType: kind,
  })

  it("takes each kind's best first, whatever scale its scores are on (#727)", () => {
    // RRF passages top out near 0.033; a card used to carry a fixed 0.5 and outrank them all.
    const docs = [row("document", "d1", 0.033), row("document", "d2", 0.02)]
    const notes = [row("note", "n1", 0.03)]
    const cards = [row("flashcard", "f1", 0.5), row("flashcard", "f2", 0.5), row("flashcard", "f3", 0.5)]
    expect(interleaveByRank([docs, notes, cards]).map((r) => r.id)).toEqual(["d1", "n1", "f1", "d2", "f2", "f3"])
  })

  it("keeps an endpoint's own order within its kind", () => {
    const docs = [row("document", "low-score-first", 0.01), row("document", "high", 0.03)]
    expect(interleaveByRank([docs, [], []]).map((r) => r.id)).toEqual(["low-score-first", "high"])
  })
})
