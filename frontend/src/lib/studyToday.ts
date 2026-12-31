/** What the Study landing counts: today's finish line, the week's study days, how mature a shelf is. */

import { apiGet } from "@/lib/apiClient"
import type { components } from "@/types/api"

export type ShelfItem = components["schemas"]["ShelfItem"]
export type StudySettings = components["schemas"]["StudySettings"]
type DailyHistoryItem = components["schemas"]["DailyHistoryItem"]

export const fetchShelves = (): Promise<ShelfItem[]> => apiGet<ShelfItem[]>("/study/shelves")

export const fetchStudySettings = (): Promise<StudySettings> => apiGet<StudySettings>("/settings/study")

/** The last week of ended sessions, bucketed by the user's local date. */
export const fetchWeekHistory = (): Promise<DailyHistoryItem[]> =>
  apiGet<DailyHistoryItem[]>("/study/history", { days: 7, tz_offset_minutes: new Date().getTimezoneOffset() })

/** YYYY-MM-DD in local time, the form `/study/history` dates its buckets. */
export function localIsoDate(day: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** Cards reviewed in sessions that ended today. */
export function doneToday(history: DailyHistoryItem[], today: Date): number {
  const key = localIsoDate(today)
  return history.filter((d) => d.date === key).reduce((sum, d) => sum + d.cards_reviewed, 0)
}

/** Days with at least one reviewed card among the seven ending today. */
export function daysStudied(history: DailyHistoryItem[], today: Date): number {
  const week = new Set<string>()
  for (let back = 0; back < 7; back++) {
    const day = new Date(today)
    day.setDate(today.getDate() - back)
    week.add(localIsoDate(day))
  }
  return new Set(history.filter((d) => d.cards_reviewed > 0 && week.has(d.date)).map((d) => d.date)).size
}

/** Today's progress: what is done against done plus what is still queued. */
export function finishLine(done: number, remaining: number): { total: number; pct: number } {
  const total = done + remaining
  return { total, pct: total === 0 ? 0 : Math.round((100 * done) / total) }
}

/** Chapter cards wait, neither due nor new, until their chapter is practised ("held"). */
export function heldText(held: number): string {
  // Short enough for a phone-width row without truncating.
  return held === 1 ? "1 card waits for its chapter" : `${held} cards wait for their chapters`
}

export function maturePct(cards: number, mature: number): number {
  return cards === 0 ? 0 : Math.round((100 * mature) / cards)
}

/** The library's own counts: books only, since a collection's cards are its books' cards again. */
export function libraryTotals(shelves: ShelfItem[]): { cards: number; mature: number } {
  return shelves
    .filter((s) => s.kind === "book")
    .reduce((acc, s) => ({ cards: acc.cards + s.cards, mature: acc.mature + s.mature }), { cards: 0, mature: 0 })
}
