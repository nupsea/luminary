/**
 * Card review on the phone (#458): the cards the server has due are saved at each sync, a
 * review is kept on the phone with the time it was made, and the server merges it into the
 * card's log when it arrives, however late, so no review is lost to one made on the desktop.
 */

import { ApiError, apiFetch, apiGet } from "@/lib/apiClient"

import type { CachedCard, CardRating, ReadingCache, ReviewEntry, ShelfCards } from "./cache"
import { SAVED_SHELVES, SHELF_LIMIT, type Shelf, shelfKey, shelfQuery } from "./studyShelves"
import { isUnreachable } from "./sync"

/** The fields of the server's FlashcardResponse a review shows. */
interface CardFields {
  id: string
  question: string
  answer: string
  cloze_text: string | null
  document_id: string | null
  section_heading: string | null
  fsrs_state: string
}

/** How often an open app asks for the shelves and their cards: a few KB each, where the change feed is a few bytes. */
export const CARDS_EVERY_MS = 5 * 60_000

const tzOffset = () => -new Date().getTimezoneOffset()

/** One shelf's cards from the server, as the phone saves them. */
async function fetchShelf(shelf: Shelf): Promise<{ saved: ShelfCards; cards: CachedCard[] }> {
  const due = await apiGet<CardFields[]>("/study/due", {
    ...shelfQuery(shelf),
    limit: SHELF_LIMIT,
    tz_offset_minutes: tzOffset(),
  })
  const cards = due.map((c) => ({
    id: c.id,
    question: c.question,
    answer: c.answer,
    clozeText: c.cloze_text,
    documentId: c.document_id,
    sectionHeading: c.section_heading,
    isNew: c.fsrs_state === "new",
  }))
  const saved = {
    shelf: shelfKey(shelf),
    cardIds: cards.map((c) => c.id),
    newIds: cards.filter((c) => c.isNew).map((c) => c.id),
    due: shelf.due,
    new: shelf.new,
    savedAt: new Date().toISOString(),
  }
  return { saved, cards }
}

/**
 * Save the server's shelves, then the cards of the first `SAVED_SHELVES` that `pick` lists, so
 * those can be studied offline; every other shelf's cards are let go.
 */
export async function saveStudy(
  cache: ReadingCache,
  server: string,
  pick: (shelves: Shelf[]) => Shelf[],
): Promise<void> {
  const shelves = await apiGet<Shelf[]>("/study/shelves", { with_notes: true })
  await cache.putStudyShelves({ server, shelves, savedAt: new Date().toISOString() })
  const saved = []
  for (const shelf of pick(shelves).slice(0, SAVED_SHELVES)) saved.push(await fetchShelf(shelf))
  await cache.keepShelves(saved, "drop")
}

/** Save one more shelf's cards, as the reader opens it, keeping the shelves saved before. */
export async function saveShelf(cache: ReadingCache, shelf: Shelf): Promise<void> {
  await cache.keepShelves([await fetchShelf(shelf)], "keep")
}

/** A saved shelf's counts now: its counts when saved, less the cards reviewed here since. */
export function shelfLeft(entry: { saved: ShelfCards; cards: CachedCard[] }, reviews: ReviewEntry[], server: string) {
  const left = dueNow(entry.cards, reviews, server)
  const leftIds = new Set(left.map((c) => c.id))
  // A card not left was reviewed here, sent or not.
  const gone = entry.saved.cardIds.filter((id) => !leftIds.has(id))
  const newIds = new Set(entry.saved.newIds)
  const goneNew = gone.filter((id) => newIds.has(id)).length
  return {
    cards: left,
    due: Math.max(0, entry.saved.due - (gone.length - goneNew)),
    new: Math.max(0, entry.saved.new - goneNew),
  }
}

/** The saved cards still to review: one reviewed here and not yet sent is done until the server says otherwise. */
export function dueNow(cards: CachedCard[], reviews: ReviewEntry[], server: string): CachedCard[] {
  const reviewed = new Set(reviews.filter((r) => r.server === server).map((r) => r.cardId))
  return cards.filter((c) => !reviewed.has(c.id))
}

/** The sitting's queue after a rating: a card rated Again comes round once more at the end. */
export function afterRating<T>(queue: T[], rating: CardRating): T[] {
  return rating === "again" ? [...queue.slice(1), queue[0]] : queue.slice(1)
}

export async function queueReview(
  cache: ReadingCache,
  server: string,
  cardId: string,
  rating: CardRating,
  at = new Date(),
): Promise<void> {
  const entry: ReviewEntry = {
    server,
    key: crypto.randomUUID(),
    cardId,
    rating,
    reviewedAt: at.toISOString(),
    sessionId: null,
    attempted: false,
  }
  await cache.commitReviews({ put: [entry] })
}

export interface SentReviews {
  sent: number
  notices: string[]
}

/** Not sent now, worth trying again later: the server is away, busy or failed. */
class TryLater extends Error {}

type Reply<T> = { ok: true; body: T } | { ok: false; status: number; detail: string }

/** A POST the phone may retry: away, busy or failed is tried again later; a refusal is returned. */
async function post<T>(path: string, body: unknown, key?: string): Promise<Reply<T>> {
  let res: Response
  try {
    res = await apiFetch(path, { method: "POST", body, headers: key ? { "Idempotency-Key": key } : undefined })
  } catch (err) {
    if (isUnreachable(err)) throw new TryLater()
    throw err
  }
  const text = res.ok ? "" : await res.text().catch(() => "")
  if (res.status === 401) throw new ApiError(res.status, res.statusText, text)
  // A 409 here is the same review still being taken: asked again later, it is answered.
  if (res.status >= 500 || res.status === 409) throw new TryLater()
  if (!res.ok) return { ok: false, status: res.status, detail: detailOf(text, res.status) }
  return { ok: true, body: (await res.json()) as T }
}

function detailOf(text: string, status: number): string {
  try {
    const detail = (JSON.parse(text) as { detail?: unknown }).detail
    if (typeof detail === "string") return detail
  } catch {
    // not JSON
  }
  return `HTTP ${status}`
}

/**
 * The session this server files the phone's reviews under: the one it gave before, until that
 * is ended, or a new one. A session is never given twice for one review: the id is written on
 * each review before it is first sent, so a retry is the same request.
 */
async function sessionFor(cache: ReadingCache, server: string): Promise<Reply<string>> {
  const held = await cache.reviewSession(server)
  if (held) return { ok: true, body: held }
  const started = await post<{ id: string }>("/study/sessions/start", { mode: "phone" })
  if (!started.ok) return started
  await cache.commitReviews({ session: { server, id: started.body.id } })
  return { ok: true, body: started.body.id }
}

/**
 * Send this server's reviews, oldest first, each under its own Idempotency-Key, then end the
 * session they were filed under so the desktop counts them. While a sitting is open (`end:
 * false`) the session is left open, so one sitting is one session however often it sends. A
 * review of a card deleted on the computer has nothing to merge into and is dropped, with a
 * notice.
 */
export async function sendReviews(
  cache: ReadingCache,
  server: string,
  { end = true }: { end?: boolean } = {},
): Promise<SentReviews> {
  const result: SentReviews = { sent: 0, notices: [] }
  try {
    let entries = (await cache.reviews()).filter((r) => r.server === server)
    const unfiled = entries.filter((r) => r.sessionId === null)
    if (unfiled.length > 0) {
      const session = await sessionFor(cache, server)
      if (!session.ok) {
        // Kept on the phone: nothing is sent until the server takes them.
        result.notices.push(`Your computer would not take this phone's reviews yet: ${session.detail}`)
        return result
      }
      const sessionId = session.body
      const filed = unfiled.map((r) => ({ ...r, sessionId }))
      await cache.commitReviews({ put: filed })
      entries = (await cache.reviews()).filter((r) => r.server === server)
    }
    entries.sort((a, b) => a.seq! - b.seq!)
    let gone = 0
    for (const entry of entries) {
      if (!entry.attempted) await cache.commitReviews({ put: [{ ...entry, attempted: true }] })
      const reply = await post<unknown>(
        `/flashcards/${encodeURIComponent(entry.cardId)}/review`,
        { rating: entry.rating, session_id: entry.sessionId, reviewed_at: entry.reviewedAt, client_seq: entry.seq },
        entry.key,
      )
      if (reply.ok) result.sent++
      else if (reply.status === 404) gone++
      else result.notices.push(`The server refused a review: ${reply.detail}`)
      await cache.commitReviews({ remove: [entry.seq!], reviewed: [entry.cardId] })
    }
    if (gone > 0) {
      result.notices.push(
        gone === 1
          ? "A card you reviewed was deleted on your computer, so that review had nothing to go to."
          : `${gone} cards you reviewed were deleted on your computer, so those reviews had nothing to go to.`,
      )
    }
    if (end) await endSession(cache, server)
  } catch (err) {
    if (err instanceof TryLater) return result
    throw err
  }
  return result
}

/** End the session once none of the phone's reviews is still to be filed under it. */
async function endSession(cache: ReadingCache, server: string): Promise<void> {
  const sessionId = await cache.reviewSession(server)
  if (!sessionId) return
  const waiting = (await cache.reviews()).some((r) => r.server === server && r.sessionId === sessionId)
  if (waiting) return
  // Ending again only counts again, and a session the server no longer has is done with.
  await post(`/study/sessions/${encodeURIComponent(sessionId)}/end`, {})
  await cache.commitReviews({ session: { server, id: null } })
}
