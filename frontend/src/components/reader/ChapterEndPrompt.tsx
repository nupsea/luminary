/**
 * The reader's offer to practise a chapter when reading moves past its end (#231).
 *
 * Asked once per chapter in a reading session ("Later" means not now, not never), and never
 * again for a book after "Don't ask for this book", which is stored on the document.
 */

import { useQueryClient } from "@tanstack/react-query"
import { GraduationCap, X } from "lucide-react"

import { Button, IconButton } from "@/components/ui/button"
import { type Chapter, setAskAtChapterEnd } from "@/lib/chapterApi"

export function ChapterEndPrompt({
  documentId,
  chapter,
  onPractice,
  onDismiss,
}: {
  documentId: string
  chapter: Chapter
  onPractice: (chapter: Chapter) => void
  onDismiss: () => void
}) {
  const qc = useQueryClient()

  async function never() {
    onDismiss()
    try {
      await setAskAtChapterEnd(documentId, false)
    } finally {
      void qc.invalidateQueries({ queryKey: ["chapters", documentId] })
    }
  }

  return (
    <div
      data-testid="chapter-end-prompt"
      role="dialog"
      aria-label="Practice this chapter"
      // Above the phone tab bar below sm.
      className="fixed bottom-20 left-1/2 z-40 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-hairline bg-raised p-4 shadow-overlay sm:bottom-6"
    >
      <div className="flex items-start gap-3">
        <GraduationCap aria-hidden size={18} className="mt-0.5 shrink-0 text-mode-recall" />
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-ink-1">
            You finished {chapter.title}.
          </p>
          <p className="mt-0.5 text-body text-ink-2">
            Practise its {chapter.cards} question{chapter.cards === 1 ? "" : "s"} while it is fresh?
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="primary"
              onClick={() => {
                onDismiss()
                onPractice(chapter)
              }}
            >
              Practice
            </Button>
            <Button onClick={onDismiss}>Later</Button>
            <Button variant="ghost" onClick={() => void never()} className="font-normal">
              Don&apos;t ask for this book
            </Button>
          </div>
        </div>
        <IconButton label="Dismiss" tooltip={false} onClick={onDismiss} className="size-7">
          <X />
        </IconButton>
      </div>
    </div>
  )
}
