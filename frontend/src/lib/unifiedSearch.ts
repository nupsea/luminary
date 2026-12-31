/**
 * Unified ⌘K search adapter layer (2D.3).
 *
 * Each backend endpoint returns its own shape. This module normalizes
 * those shapes into a single discriminated union so SearchDialog never
 * has to know about per-endpoint fields. The parallel fetch is the
 * easy part -- this adapter layer is the decoupling work.
 */

import { apiGet } from "@/lib/apiClient"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { libraryScopedStorage } from "@/lib/libraryScope"
import type { components } from "@/types/api"

type SearchResponse = components["schemas"]["SearchResponse"]
type NoteSearchResponse = components["schemas"]["NoteSearchResponse"]
type FlashcardSearchResponse = components["schemas"]["FlashcardSearchResponse"]

export type SearchKind = "document" | "note" | "flashcard"

export interface UnifiedSearchResult {
  kind: SearchKind
  /** Stable per-result key for React lists. Composed of `${kind}:${innerId}[:suffix]`. */
  key: string
  /** Primary identifier (chunk_id, note_id, or flashcard_id depending on kind). */
  id: string
  /** Title to display in the result row. */
  title: string
  /** Snippet line under the title. May be empty. */
  snippet: string
  /** Best-effort relevance score (higher = better). */
  score: number
  /** Owning document id when the result hangs off one (notes, flashcards, doc chunks). */
  documentId: string | null
  /** Free-form sub-line (section heading, page, deck source, etc.). */
  context: string
  /** The document's kind for a document hit, or 'note' / 'flashcard' for the others. */
  contentType: string
}

// Adapters ---------------------------------------------------------------

export function adaptDocumentResults(resp: SearchResponse): UnifiedSearchResult[] {
  const out: UnifiedSearchResult[] = []
  for (const group of resp.results) {
    for (const m of group.matches) {
      const ctxParts = [m.section_heading || "", m.page > 0 ? `p.${m.page}` : ""].filter(Boolean)
      out.push({
        kind: "document",
        key: `document:${m.chunk_id}`,
        id: m.chunk_id,
        title: humanizeTitle(group.document_title),
        snippet: m.text_excerpt,
        score: m.relevance_score,
        documentId: m.document_id,
        context: ctxParts.join(" · "),
        contentType: group.kind,
      })
    }
  }
  return out
}

export function adaptNoteResults(resp: NoteSearchResponse): UnifiedSearchResult[] {
  return resp.results.map((r) => ({
    kind: "note",
    key: `note:${r.note_id}`,
    id: r.note_id,
    title: deriveNoteTitle(r.content),
    snippet: r.content.slice(0, 240),
    score: r.score,
    documentId: r.document_id,
    context: r.group_name ?? r.tags.slice(0, 3).join(", "),
    contentType: "note",
  }))
}

export function adaptFlashcardResults(
  resp: FlashcardSearchResponse,
): UnifiedSearchResult[] {
  return resp.items.map((c) => ({
    kind: "flashcard",
    key: `flashcard:${c.id}`,
    id: c.id,
    title: c.question,
    snippet: c.answer,
    // /flashcards/search returns no score per card; the merge goes by rank (#727).
    score: 0,
    documentId: c.document_id,
    context: c.flashcard_type ?? c.source ?? "",
    contentType: "flashcard",
  }))
}

function deriveNoteTitle(content: string): string {
  const firstLine = content.split("\n", 1)[0] ?? ""
  const stripped = firstLine.replace(/^#+\s*/, "").trim()
  return (stripped || content.trim() || "Untitled note").slice(0, 120)
}

// Aggregator -------------------------------------------------------------

export interface UnifiedSearchOptions {
  q: string
  kinds?: SearchKind[]
  limit?: number
}

export async function fetchUnifiedSearch({
  q,
  kinds,
  limit = 20,
}: UnifiedSearchOptions): Promise<UnifiedSearchResult[]> {
  const trimmed = q.trim()
  if (!trimmed) return []
  const enabled = new Set<SearchKind>(kinds && kinds.length > 0 ? kinds : ["document", "note", "flashcard"])

  const docs = enabled.has("document")
    ? apiGet<SearchResponse>("/search", { q: trimmed, limit }).then(adaptDocumentResults).catch(() => [])
    : Promise.resolve<UnifiedSearchResult[]>([])
  const notes = enabled.has("note")
    ? apiGet<NoteSearchResponse>("/notes/search", { q: trimmed, k: limit })
        .then(adaptNoteResults)
        .catch(() => [])
    : Promise.resolve<UnifiedSearchResult[]>([])
  const cards = enabled.has("flashcard")
    ? apiGet<FlashcardSearchResponse>("/flashcards/search", {
        query: trimmed,
        page_size: limit,
      })
        .then(adaptFlashcardResults)
        .catch(() => [])
    : Promise.resolve<UnifiedSearchResult[]>([])

  const [d, n, c] = await Promise.all([docs, notes, cards])
  return interleaveByRank([d, n, c])
}

/**
 * Each kind's results in its own order, taken in turns: the first passage, note and card,
 * then the second of each (#727). The endpoints score on different scales -- RRF tops out
 * near 0.033 and cards carry no score -- so comparing scores across kinds put every card
 * above every passage. Within a kind the endpoint's own order stands.
 */
export function interleaveByRank(lists: UnifiedSearchResult[][]): UnifiedSearchResult[] {
  const out: UnifiedSearchResult[] = []
  const longest = Math.max(0, ...lists.map((l) => l.length))
  for (let i = 0; i < longest; i++) {
    for (const list of lists) if (i < list.length) out.push(list[i])
  }
  return out
}

// Recent seeks (2D.4) ----------------------------------------------------

const RECENT_KEY = "luminary:recentSeeks"
const RECENT_MAX = 5

export function loadRecentSeeks(): string[] {
  try {
    const raw = libraryScopedStorage(localStorage).getItem(RECENT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((s): s is string => typeof s === "string").slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

export function pushRecentSeek(q: string): void {
  const trimmed = q.trim()
  if (!trimmed) return
  try {
    const current = loadRecentSeeks().filter((s) => s !== trimmed)
    current.unshift(trimmed)
    libraryScopedStorage(localStorage).setItem(RECENT_KEY, JSON.stringify(current.slice(0, RECENT_MAX)))
  } catch {
    // Quota / privacy mode: drop silently.
  }
}
