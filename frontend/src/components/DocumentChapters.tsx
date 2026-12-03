/**
 * DocumentChapters -- a book's chapters with their questions (#231), in the reader's Practice dock.
 *
 * Shown once any chapter has cards. Picking a chapter, or "Random" (weighted toward chapters not
 * practised yet, `pickChapter`), opens it in the dock's own chapter panel. Study draws the same
 * chapters as a map (`pages/Study/ChapterMap.tsx`).
 */

import { useQuery } from "@tanstack/react-query"
import { BookOpen, ChevronRight, Shuffle } from "lucide-react"

import { type Chapter, chapterStatus, fetchChapters, pickChapter } from "@/lib/chapterApi"

export function DocumentChapters({
  documentId,
  className = "mb-8",
  onOpen,
}: {
  documentId: string
  className?: string
  onOpen: (chapter: Chapter) => void
}) {
  const { data } = useQuery({
    queryKey: ["chapters", documentId],
    queryFn: () => fetchChapters(documentId),
    staleTime: 60_000,
  })
  const chapters = data?.chapters ?? []
  if (!chapters.some((c) => c.cards > 0)) return null

  function random() {
    const chapter = pickChapter(chapters)
    if (chapter) onOpen(chapter)
  }

  return (
    <div data-testid="document-chapters" className={`${className} rounded-xl border border-border bg-card/40 p-5`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen size={18} className="text-primary" />
          <h2 className="text-lg font-semibold text-foreground">Chapters</h2>
        </div>
        <button
          onClick={random}
          title="A chapter at random, favouring ones you have not practised"
          className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        >
          <Shuffle size={14} /> Random chapter
        </button>
      </div>
      <div className="flex flex-col divide-y divide-border/50 rounded-md border border-border/60">
        {chapters.map((c) => (
          <button
            key={c.id}
            onClick={() => onOpen(c)}
            disabled={c.cards === 0}
            title={c.cards === 0 ? "Its questions are not written yet" : `Practise ${c.title}`}
            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-default disabled:hover:bg-transparent"
          >
            <span className="min-w-0 flex-1 truncate text-foreground/90">{c.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{chapterStatus(c)}</span>
            {c.cards > 0 && <ChevronRight size={14} className="shrink-0 text-muted-foreground" />}
          </button>
        ))}
      </div>
    </div>
  )
}
