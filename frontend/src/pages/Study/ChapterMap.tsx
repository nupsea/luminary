/**
 * A book's chapters as a map (DS3): each with how mature its cards are and what is due. Practise
 * opens the mode and count choice (#231); the reader's dock keeps its list instead.
 */

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { BookOpen, Shuffle } from "lucide-react"

import { ChapterPracticeSetup } from "@/components/ChapterPracticeSetup"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { SectionHeading } from "@/components/ui/heading"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { type Chapter, chapterStatus, fetchChapters, pickChapter } from "@/lib/chapterApi"
import type { StudyMode } from "@/lib/studySessionService"
import { maturePct } from "@/lib/studyToday"

export function ChapterMap({
  documentId,
  onPractice,
}: {
  documentId: string
  onPractice: (chapter: Chapter, mode: StudyMode, count: number) => void
}) {
  const [open, setOpen] = useState<Chapter | null>(null)
  const { data, isLoading, isError } = useQuery({
    queryKey: ["chapters", documentId],
    queryFn: () => fetchChapters(documentId),
    staleTime: 60_000,
  })
  const chapters = data?.chapters ?? []

  if (isLoading) {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[152px]" />)}
      </div>
    )
  }
  if (isError) return <p className="text-ui text-negative-fg">Could not load this book's chapters.</p>
  if (chapters.length === 0) {
    return <EmptyState icon={BookOpen} title="No chapters found" hint="This book has no chapter headings to practise by." />
  }

  const random = () => {
    const chapter = pickChapter(chapters)
    if (chapter) setOpen(chapter)
  }

  return (
    <section aria-labelledby="chapters-h" className="flex flex-col gap-3">
      <SectionHeading
        id="chapters-h"
        title="Chapters"
        count={chapters.length}
        action={
          <Button onClick={random} title="A chapter at random, favouring ones you have not practised">
            <Shuffle aria-hidden /> Random chapter
          </Button>
        }
      />
      <ol className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        {chapters.map((c, i) => (
          <ChapterCard key={c.id} n={i + 1} chapter={c} onOpen={() => setOpen(c)} />
        ))}
      </ol>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent>
          {open && (
            <>
              <DialogTitle>{open.title}</DialogTitle>
              <DialogDescription className="sr-only">How many of this chapter's questions to practise, and how</DialogDescription>
              <ChapterPracticeSetup
                chapter={open}
                starting={null}
                onStart={(mode, count) => {
                  setOpen(null)
                  onPractice(open, mode, count)
                }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}

function ChapterCard({ n, chapter, onOpen }: { n: number; chapter: Chapter; onOpen: () => void }) {
  const written = chapter.cards > 0
  const pct = maturePct(chapter.cards, chapter.mature)
  return (
    <li className="flex min-h-[152px] flex-col gap-3 rounded-lg border border-hairline bg-raised p-4">
      <span className="text-caption font-semibold uppercase tracking-wide text-ink-2">Chapter {n}</span>
      <h3 title={chapter.title} className="line-clamp-2 min-h-[39px] text-body font-semibold text-ink-1">
        {chapter.title}
      </h3>
      {written && (
        <div className="flex items-center gap-2.5" title="Cards held for 3 weeks or more">
          <Progress value={pct} label={`${pct}% of this chapter's cards are mature`} className="h-1" />
          <span className="min-w-[34px] text-right text-caption tabular-nums text-ink-2">{pct}%</span>
        </div>
      )}
      <div className="mt-auto flex min-h-8 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-caption text-ink-2">
          {written ? chapterStatus(chapter) : "Questions not written yet"}
        </span>
        {written && (
          <Button onClick={onOpen} aria-label={`Practise chapter ${n}`} title="Recall or explain, and how many questions">
            Practise
          </Button>
        )}
      </div>
    </li>
  )
}
