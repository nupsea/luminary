/**
 * The phone's Study shelves: a collection, a book or the Notes shelf, each studied on its own
 * rather than as one queue of the whole library, which on a long-used library is mostly cards
 * from documents the reader no longer cares about. The reader hides those on the phone, and
 * the shelves last studied and starred come first.
 */

import type { components } from "@/types/api"

export type Shelf = components["schemas"]["ShelfItem"]

/** One key per shelf: a collection and a document may share an id. */
export const shelfKey = (shelf: Pick<Shelf, "kind" | "id">) => `${shelf.kind}:${shelf.id}`

/** The cards one sitting asks: short enough for a few minutes, with Keep going after. */
export const SESSION = 20
/** The cards saved per shelf for offline: two sittings' worth, due reviews first. */
export const SHELF_LIMIT = 40
/** How many shelves keep their cards on the phone: the first ones the reader sees. */
export const SAVED_SHELVES = 6

/** What the reader chose on this phone. Kept apart from the synced copy, so a re-pair keeps it. */
export interface StudyChoices {
  /** Shelf keys left out of the list. */
  hidden: string[]
  /** Shelf key to when it was last studied here, ISO. */
  studied: Record<string, string>
}

const KEY = "luminary-phone-study"
const NONE: StudyChoices = { hidden: [], studied: {} }

export function parseChoices(raw: string | null): StudyChoices {
  try {
    const value = JSON.parse(raw ?? "{}") as Partial<StudyChoices>
    const hidden = Array.isArray(value.hidden) ? value.hidden.filter((k) => typeof k === "string") : []
    const studied: Record<string, string> = {}
    if (value.studied && typeof value.studied === "object") {
      for (const [k, at] of Object.entries(value.studied)) if (typeof at === "string") studied[k] = at
    }
    return { hidden, studied }
  } catch {
    return NONE
  }
}

export const loadChoices = (): StudyChoices => parseChoices(localStorage.getItem(KEY))
export const keepChoices = (choices: StudyChoices) => localStorage.setItem(KEY, JSON.stringify(choices))

export function withHidden(choices: StudyChoices, key: string, hidden: boolean): StudyChoices {
  const rest = choices.hidden.filter((k) => k !== key)
  return { ...choices, hidden: hidden ? [...rest, key] : rest }
}

export const withStudied = (choices: StudyChoices, key: string, at = new Date().toISOString()): StudyChoices => ({
  ...choices,
  studied: { ...choices.studied, [key]: at },
})

/**
 * The shelves with something to do, in the order the phone lists them: last studied here,
 * then starred books, then the server's order (collections, then books by last opened). A
 * hidden shelf is listed apart.
 */
export function arrangeShelves(
  shelves: Shelf[],
  choices: StudyChoices,
  starred: ReadonlySet<string>,
): { shown: Shelf[]; hidden: Shelf[] } {
  const hidden = new Set(choices.hidden)
  const live = shelves.filter((s) => s.due + s.new > 0)
  const rank = (s: Shelf, index: number) => ({
    studied: choices.studied[shelfKey(s)] ?? "",
    // Starred books, and the reader's own notes, ahead of the rest.
    starred: s.kind === "notes" || (s.kind === "book" && starred.has(s.id)) ? 1 : 0,
    index,
  })
  const ranked = live
    .map((s, i) => ({ s, r: rank(s, i) }))
    .sort((a, b) => b.r.studied.localeCompare(a.r.studied) || b.r.starred - a.r.starred || a.r.index - b.r.index)
    .map(({ s }) => s)
  return {
    shown: ranked.filter((s) => !hidden.has(shelfKey(s))),
    hidden: ranked.filter((s) => hidden.has(shelfKey(s))),
  }
}

/** The query that asks the server for one shelf's cards. */
export function shelfQuery(shelf: Shelf): Record<string, string | boolean> {
  if (shelf.kind === "collection") return { collection_id: shelf.id }
  if (shelf.kind === "notes") return { notes: true }
  return { document_id: shelf.id }
}

/**
 * The reviews due across the shown shelves, for the tab's count: books and the Notes shelf
 * only, since a collection's cards are its books' and notes' cards again.
 */
export function reviewsDue(shown: Shelf[], left: (shelf: Shelf) => { due: number }): number {
  return shown.filter((s) => s.kind !== "collection").reduce((n, s) => n + left(s).due, 0)
}
