/** One book in Study (DS3): practise it by chapter, or manage its cards. */

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BookOpen, Brain, MessageSquareQuote } from "lucide-react"

import { DocumentTopics, type StudyTopic } from "@/components/DocumentTopics"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { StatPill } from "@/components/ui/stat-pill"
import type { Chapter } from "@/lib/chapterApi"
import type { StudyFilters, StudyMode } from "@/lib/studySessionService"
import { fetchShelves, maturePct } from "@/lib/studyToday"

import { ChapterMap } from "./ChapterMap"
import { FlashcardManager } from "./FlashcardManager"

type Tab = "practise" | "manage"

interface BookViewProps {
  documentId: string
  title: string | null
  onRecall: (filters?: StudyFilters, resumeId?: string) => void
  onExplain: (filters?: StudyFilters, resumeId?: string) => void
  onPracticeChapter: (chapter: Chapter, mode: StudyMode, count: number) => void
  onStudySection: (sectionId: string) => void
  onTeachbackSection: (sectionId: string) => void
  onStudyAll: (topics: StudyTopic[], perChapter: number) => void
}

export function BookView({
  documentId,
  title,
  onRecall,
  onExplain,
  onPracticeChapter,
  onStudySection,
  onTeachbackSection,
  onStudyAll,
}: BookViewProps) {
  const [tab, setTab] = useState<Tab>("practise")
  // Shared with the landing's query, so opening a book from Shelves costs no second fetch.
  const { data: shelves } = useQuery({ queryKey: ["study-shelves"], queryFn: fetchShelves, staleTime: 30_000 })
  const shelf = shelves?.find((s) => s.kind === "book" && s.id === documentId)

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <section aria-labelledby="book-h" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-[1_1_240px] items-center gap-2.5">
            <BookOpen aria-hidden className="size-[18px] shrink-0 text-ink-2" />
            <h2 id="book-h" title={title ?? undefined} className="truncate text-lg font-semibold text-ink-1">
              {title ?? "This book"}
            </h2>
            <Badge variant="info">Book</Badge>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onRecall()} title="Flashcards from the whole book">
              <Brain aria-hidden className="text-mode-recall" /> Recall
            </Button>
            <Button onClick={() => onExplain()} title="Teach the book's cards back in your own words">
              <MessageSquareQuote aria-hidden className="text-mode-explain" /> Explain
            </Button>
          </div>
        </div>
        {shelf && (
          <div className="flex flex-wrap gap-1.5" aria-label="Book summary">
            <StatPill value={`${maturePct(shelf.cards, shelf.mature)}%`} label="mature" tip="Cards held for 3 weeks or more" />
            <StatPill value={shelf.due} label="due" />
            <StatPill value={shelf.new} label="new" tip="Studying one book is not capped by the daily new-card number" />
          </div>
        )}
      </section>

      <SegmentedControl<Tab>
        label="Book view"
        value={tab}
        onChange={setTab}
        className="self-start"
        options={[
          { value: "practise", label: "Practise" },
          { value: "manage", label: "Manage cards" },
        ]}
      />

      {tab === "practise" ? (
        <>
          <ChapterMap documentId={documentId} onPractice={onPracticeChapter} />
          <DocumentTopics
            documentId={documentId}
            onStudySection={onStudySection}
            onTeachbackSection={onTeachbackSection}
            onStudyAll={onStudyAll}
          />
        </>
      ) : (
        <FlashcardManager documentId={documentId} onStartStudy={onRecall} onStartTeachback={onExplain} />
      )}
    </div>
  )
}
