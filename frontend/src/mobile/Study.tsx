import { ArrowLeft } from "lucide-react"
import { useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { Button, IconButton } from "@/components/ui/button"
import { parseClozeSegments } from "@/lib/clozeUtils"

import { useBack } from "./back"
import type { CachedCard, CardRating } from "./cache"
import { afterRating } from "./reviews"
import { TOUCH } from "./touch"

const RATINGS: { rating: CardRating; label: string }[] = [
  { rating: "again", label: "Again" },
  { rating: "hard", label: "Hard" },
  { rating: "good", label: "Good" },
  { rating: "easy", label: "Easy" },
]

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

/** The Study tab (#458): how many cards are due, and the way in. */
export function StudyHome({
  due,
  unsent,
  synced,
  onStart,
}: {
  due: number
  unsent: number
  synced: boolean
  onStart: () => void
}) {
  return (
    <section className="flex flex-col gap-3">
      <p className="text-title font-semibold text-ink-1">
        {due > 0 ? `${plural(due, "card", "cards")} to review` : synced ? "Nothing to review now." : "No cards saved yet."}
      </p>
      {due > 0 && (
        <Button variant="primary" size="md" className="h-11" onClick={onStart}>
          Review
        </Button>
      )}
      {unsent > 0 && (
        <p className="text-ui text-ink-2">{plural(unsent, "review", "reviews")} not sent to your computer yet.</p>
      )}
      <p className="text-caption text-ink-3">
        The cards due when this phone last synced. Reviews work offline: they are sent when the phone connects, and
        merge with reviews made on your computer.
      </p>
    </section>
  )
}

/**
 * One sitting with the cards due: the question, then the answer and four ratings. A card rated
 * Again comes round once more at the end; each rating is kept on the phone as it is made.
 */
export function Review({
  cards,
  onRate,
  onClose,
}: {
  cards: CachedCard[]
  onRate: (cardId: string, rating: CardRating) => void
  onClose: () => void
}) {
  const [queue, setQueue] = useState(cards)
  const [revealed, setRevealed] = useState(false)
  const [reviewed, setReviewed] = useState(0)
  useBack(onClose)
  const card = queue[0]

  function rate(rating: CardRating) {
    onRate(card.id, rating)
    setReviewed((n) => n + 1)
    setQueue((q) => afterRating(q, rating))
    setRevealed(false)
  }

  return (
    <article className="flex min-h-[70vh] flex-col gap-4">
      <header className="lum-safe-sticky -mx-6 flex items-center gap-2 border-b border-hairline bg-canvas px-6 pb-2">
        <IconButton label="Back to Study" {...TOUCH} onClick={onClose}>
          <ArrowLeft />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-1">
          {card ? `${plural(queue.length, "card", "cards")} left` : "Done"}
        </h2>
      </header>
      {card ? (
        <>
          <div className="flex flex-1 flex-col gap-4">
            {card.sectionHeading && <p className="text-caption text-ink-3">{card.sectionHeading}</p>}
            <CardFace card={card} revealed={revealed} />
          </div>
          <div className="lum-safe-bottom sticky bottom-0 -mx-6 border-t border-hairline bg-canvas px-6 pt-3">
            {revealed ? (
              <div className="grid grid-cols-4 gap-2">
                {RATINGS.map(({ rating, label }) => (
                  <Button
                    key={rating}
                    variant={rating === "good" ? "primary" : "secondary"}
                    size="md"
                    className="h-11 px-2"
                    onClick={() => rate(rating)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            ) : (
              <Button variant="primary" size="md" className="h-11 w-full" onClick={() => setRevealed(true)}>
                Show answer
              </Button>
            )}
          </div>
        </>
      ) : (
        <section className="flex flex-col gap-3">
          <p className="text-title font-semibold text-ink-1">{plural(reviewed, "review", "reviews")} done.</p>
          <p className="text-ui text-ink-2">
            They are sent to your computer when this phone connects. Cards due again come back after the next sync.
          </p>
          <Button size="md" className="h-11" onClick={onClose}>
            Back to Study
          </Button>
        </section>
      )}
    </article>
  )
}

function CardFace({ card, revealed }: { card: CachedCard; revealed: boolean }) {
  const blanks = card.clozeText ? parseClozeSegments(card.clozeText) : []
  if (blanks.some((s) => s.type === "blank")) {
    return (
      <p className="text-body leading-relaxed text-ink-1">
        {blanks.map((s, i) =>
          s.type === "text" ? (
            <span key={i}>{s.content}</span>
          ) : (
            <span key={i} className="rounded bg-hover px-1 font-semibold">
              {revealed ? s.term : "[...]"}
            </span>
          ),
        )}
      </p>
    )
  }
  return (
    <>
      <MarkdownRenderer className="text-title font-semibold text-ink-1" bracketMath={false}>
        {card.question}
      </MarkdownRenderer>
      {revealed && (
        <MarkdownRenderer className="border-t border-hairline pt-4 text-body leading-relaxed text-ink-1" bracketMath={false}>
          {card.answer}
        </MarkdownRenderer>
      )}
    </>
  )
}
