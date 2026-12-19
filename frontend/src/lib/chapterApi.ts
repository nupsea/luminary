/**
 * Chapter practice (#231): a document's chapters, admitting one to review, and the reader's
 * end-of-chapter offer.
 */

import { apiGet, apiPost, apiPut } from "@/lib/apiClient"
import type { Flashcard } from "@/lib/studyApi"
import type { components } from "@/types/api"

export type Chapter = components["schemas"]["ChapterItem"]
export type ChapterList = components["schemas"]["ChapterList"]

export const fetchChapters = (documentId: string) =>
  apiGet<ChapterList>(`/sections/${documentId}/chapters`)

/** Draws *count* of the chapter's cards at random, unpractised first, and admits them to review. */
export const practiceChapter = (documentId: string, chapterId: string, count: number) =>
  apiPost<Flashcard[]>(`/sections/${documentId}/chapters/${chapterId}/practice`, { count })

/** How many questions a chapter run starts at, before the learner changes it. */
const DEFAULT_DRAW = 10

export function defaultDrawCount(chapter: Chapter): number {
  return Math.min(DEFAULT_DRAW, chapter.cards)
}

/** A chapter's questions in a few words: how many are new and how many are due. */
export function chapterStatus(chapter: Chapter): string {
  if (chapter.cards === 0) return "not written yet"
  if (chapter.held === chapter.cards) return `${chapter.cards} new`
  if (chapter.held > 0) return `${chapter.held} new, ${chapter.due} due`
  return `${chapter.due} due of ${chapter.cards}`
}

export const setAskAtChapterEnd = (documentId: string, ask: boolean) =>
  apiPut<void>(`/sections/${documentId}/chapters/prompt`, { ask_at_chapter_end: ask })

export type ChapterPretest = components["schemas"]["ChapterPretest"]

/** Draws the chapter's pretest arm the first time (#628); its questions come only in the on arm. */
export const startPretest = (documentId: string, chapterId: string) =>
  apiPost<ChapterPretest>(`/sections/${documentId}/chapters/${chapterId}/pretest`)

/**
 * The chapter whose opening the reader just reached from another place, while none of its
 * questions has been practised. Only the opening counts: a pretest is for before reading, and a
 * resumed place mid-chapter is not before.
 */
export function chapterOpened(
  chapters: Chapter[],
  fromIndex: number | undefined,
  place: ReaderPlace,
): Chapter | null {
  const here = chapterIndexAt(chapters, place)
  if (here === undefined || here === fromIndex) return null
  const chapter = chapters[here]
  const atOpening =
    "sectionId" in place ? chapter.section_ids[0] === place.sectionId : place.page === chapter.page_start
  const unpractised = chapter.cards > 0 && chapter.held === chapter.cards
  return atOpening && unpractised ? chapter : null
}

/**
 * Whether a pretest still waiting (behind the last chapter's end prompt) is still before its
 * chapter: once the reader is in another chapter, it no longer is.
 */
export function stillBefore(chapters: Chapter[], place: ReaderPlace, chapterId: string): boolean {
  const here = chapterIndexAt(chapters, place)
  return here !== undefined && chapters[here].id === chapterId
}

/** Where the reader is, as each view knows it: the Read view by section, the PDF view by page. */
export type ReaderPlace = { sectionId: string } | { page: number }

/** The chapter at *place*; undefined outside every chapter (front matter, a blank page between). */
export function chapterIndexAt(chapters: Chapter[], place: ReaderPlace): number | undefined {
  const i =
    "sectionId" in place
      ? chapters.findIndex((c) => c.section_ids.includes(place.sectionId))
      : chapters.findIndex(
          (c) => c.page_start > 0 && c.page_start <= place.page && place.page <= c.page_end,
        )
  return i < 0 ? undefined : i
}

/**
 * The chapter the reader just finished, when reading moved from one chapter into a later one.
 * Arriving in a chapter (a resumed position) counts the one before it as read, so a chapter
 * finished in an earlier visit is still offered. Moving back, or within a chapter, finishes nothing.
 */
export function finishedChapter(
  chapters: Chapter[],
  fromIndex: number | undefined,
  toIndex: number | undefined,
): Chapter | null {
  if (toIndex === undefined) return null
  if (fromIndex === undefined) return chapters[toIndex - 1] ?? null
  return toIndex > fromIndex ? (chapters[fromIndex] ?? null) : null
}

/** Offered only for a chapter that has cards nobody has practised yet. */
export function worthOffering(chapter: Chapter): boolean {
  return chapter.cards > 0 && chapter.held > 0
}

/**
 * What a finished chapter means for the reader now: offer it, wait for its questions to be
 * written, or neither (already practised, or the book asks not to be offered).
 */
export function chapterEndState(
  list: ChapterList | undefined,
  finishedId: string | null,
): { offer: Chapter | null; awaiting: boolean } {
  const chapter = list?.chapters.find((c) => c.id === finishedId)
  if (!list?.ask_at_chapter_end || !chapter) return { offer: null, awaiting: false }
  return { offer: worthOffering(chapter) ? chapter : null, awaiting: chapter.cards === 0 }
}

/**
 * A chapter to practise from the whole book, weighted toward chapters not practised yet:
 * an unpractised chapter is three times as likely as one already in review.
 */
export function pickChapter(chapters: Chapter[], random: () => number = Math.random): Chapter | null {
  const weights: number[] = chapters.map((c) => (c.cards === 0 ? 0 : c.held > 0 ? 3 : 1))
  const total = weights.reduce((a, b) => a + b, 0)
  if (total === 0) return null
  let target = random() * total
  for (let i = 0; i < chapters.length; i++) {
    target -= weights[i]
    if (target < 0) return chapters[i]
  }
  return chapters[chapters.length - 1]
}
