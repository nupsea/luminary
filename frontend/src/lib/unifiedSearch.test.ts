/**
 * Pure-function tests for the unified search adapters (2D.3).
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

import type { components } from "@/types/api"

vi.mock("@/lib/apiClient", () => ({
  apiGet: vi.fn(),
}))

import { apiGet } from "@/lib/apiClient"

import {
  adaptDocumentResults,
  adaptFlashcardResults,
  adaptNoteResults,
  fetchUnifiedSearch,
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
    expect(out[0].score).toBe(0.5)
  })
})

describe("fetchUnifiedSearch", () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockReset()
  })

  it("does not place every flashcard above a document or note hit", async () => {
    // /search and /notes/search return RRF scores, at most 2/61. A card's fixed
    // score must not be compared with those scores.
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/search") {
        return {
          results: [
            {
              document_id: "doc-1",
              document_title: "Optics",
              kind: "book",
              matches: [
                {
                  chunk_id: "c1",
                  document_id: "doc-1",
                  section_heading: "Lenses",
                  page: 3,
                  text_excerpt: "A lens bends light",
                  relevance_score: 2 / 61,
                  global_rank: 1,
                },
              ],
            },
          ],
        }
      }
      if (path === "/notes/search") {
        return {
          query: "lens",
          total: 1,
          results: [
            {
              note_id: "n1",
              content: "Lens note",
              tags: [],
              group_name: null,
              document_id: "doc-1",
              score: 1 / 61,
              source: "fts",
            },
          ],
        }
      }
      if (path === "/flashcards/search") {
        return {
          items: [
            {
              id: "f1",
              document_id: "doc-1",
              question: "What does a lens do?",
              answer: "It bends light.",
              flashcard_type: "qa",
            },
          ],
          total: 1,
          page: 1,
          page_size: 20,
        }
      }
      throw new Error(path)
    })

    const out = await fetchUnifiedSearch({ q: "lens" })
    expect(out.map((row) => row.kind)).toEqual(["document", "note", "flashcard"])
  })
})
