/**
 * A few of a chapter's questions before it is read (#628).
 *
 * Guessing first helps even when the guess is wrong, so the answer stays hidden until the reader
 * guesses or asks for it. Nothing here is a review: no answer is sent, and no schedule moves
 * (I-91). Closing at any point just returns to reading.
 */

import { useState } from "react"
import { Lightbulb, X } from "lucide-react"

import { Button, IconButton } from "@/components/ui/button"
import type { OpenPretest } from "./useChapterPretest"

export function ChapterPretest({
  pretest,
  onJumpToSource,
  onClose,
}: {
  pretest: OpenPretest
  onJumpToSource: (sectionId: string) => void
  onClose: () => void
}) {
  const [index, setIndex] = useState(0)
  const [guess, setGuess] = useState("")
  const [shown, setShown] = useState(false)
  const card = pretest.cards[index]
  const last = index === pretest.cards.length - 1

  function next() {
    if (last) return onClose()
    setIndex(index + 1)
    setGuess("")
    setShown(false)
  }

  return (
    <div
      data-testid="chapter-pretest"
      role="dialog"
      aria-label="Before you read"
      // Above the phone tab bar below sm.
      className="fixed bottom-20 left-1/2 z-40 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-hairline bg-raised p-4 shadow-overlay sm:bottom-6"
    >
      <div className="flex items-start gap-3">
        <Lightbulb aria-hidden size={18} className="mt-0.5 shrink-0 text-mode-recall" />
        <div className="min-w-0 flex-1">
          <p className="text-caption text-ink-3">
            Before you read {pretest.chapter.title} · {index + 1} of {pretest.cards.length}
          </p>
          <p className="mt-1 text-body font-medium text-ink-1">{card.question}</p>
          {!shown ? (
            <>
              <textarea
                value={guess}
                onChange={(e) => setGuess(e.target.value)}
                rows={2}
                placeholder="Your best guess. A wrong one still helps."
                aria-label="Your guess"
                className="mt-2 w-full resize-y rounded-lg border border-hairline bg-raised p-2 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
              />
              <div className="mt-2 flex gap-2">
                <Button variant="primary" onClick={() => setShown(true)}>
                  {guess.trim() ? "Check" : "Show answer"}
                </Button>
                <Button variant="ghost" onClick={onClose}>
                  Skip
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-body text-ink-1">{card.answer}</p>
              {card.source_excerpt && (
                <blockquote className="mt-2 border-l-2 border-hairline pl-3 text-ui text-ink-2">
                  {card.source_excerpt}
                </blockquote>
              )}
              <div className="mt-3 flex gap-2">
                <Button variant="primary" onClick={next}>
                  {last ? "Start reading" : "Next"}
                </Button>
                {card.section_id && (
                  <Button variant="ghost" onClick={() => onJumpToSource(card.section_id as string)}>
                    Show in text
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
        <IconButton label="Close" tooltip={false} onClick={onClose} className="size-7">
          <X />
        </IconButton>
      </div>
    </div>
  )
}
