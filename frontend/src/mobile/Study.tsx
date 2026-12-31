import { ArrowLeft, EyeOff } from "lucide-react"
import { useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { Badge } from "@/components/ui/badge"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { parseClozeSegments } from "@/lib/clozeUtils"
import { humanizeTitle } from "@/lib/humanizeTitle"

import { useBack } from "./back"
import type { CachedCard, CardRating } from "./cache"
import { afterRating } from "./reviews"
import { type Shelf, shelfKey } from "./studyShelves"
import { TOUCH } from "./touch"

const RATINGS: { rating: CardRating; label: string }[] = [
  { rating: "again", label: "Again" },
  { rating: "hard", label: "Hard" },
  { rating: "good", label: "Good" },
  { rating: "easy", label: "Easy" },
]

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

const KIND: Record<Shelf["kind"], string> = { collection: "Collection", book: "Book", notes: "Your notes" }

/** What a shelf has left, as its row says it. */
export interface ShelfLeft {
  due: number
  new: number
  /** Its cards are on the phone, so it opens offline. */
  saved: boolean
}

/** The shelves listed first; the rest wait under "N more shelves", so the tab stays short. */
const FIRST = 8

function counts({ due, new: fresh }: ShelfLeft): string {
  if (due === 0 && fresh === 0) return "Done for now"
  const parts = []
  if (due > 0) parts.push(`${due} to review`)
  if (fresh > 0) parts.push(`${fresh} new`)
  return parts.join(" · ")
}

/**
 * The Study tab (#458): one row per shelf with something to do, last studied and starred
 * first. A shelf is studied on its own, a sitting at a time; one the reader does not want on
 * the phone is hidden here, and listed apart to bring back.
 */
export function StudyHome({
  shown,
  hidden,
  left,
  unsent,
  synced,
  notice,
  onOpen,
  onHide,
}: {
  shown: Shelf[]
  hidden: Shelf[]
  left: (shelf: Shelf) => ShelfLeft
  unsent: number
  synced: boolean
  notice: { shelf: string; text: string } | null
  onOpen: (shelf: Shelf) => void
  onHide: (shelf: Shelf, hidden: boolean) => void
}) {
  const rows = { left, synced, notice, onOpen, onHide }
  return (
    <section className="flex flex-col gap-3">
      {shown.length === 0 && (
        <p className="text-title font-semibold text-ink-1">
          {hidden.length > 0
            ? "Every shelf with cards is hidden."
            : synced
              ? "Nothing to review now."
              : "No cards saved yet."}
        </p>
      )}
      {shown.length > 0 && <ShelfList shelves={shown.slice(0, FIRST)} {...rows} />}
      {shown.length > FIRST && (
        <details className="text-ui text-ink-2">
          <summary>{plural(shown.length - FIRST, "more shelf", "more shelves")}</summary>
          <ShelfList shelves={shown.slice(FIRST)} {...rows} />
        </details>
      )}
      {hidden.length > 0 && (
        <details className="text-ui text-ink-2">
          <summary>{plural(hidden.length, "shelf", "shelves")} hidden on this phone</summary>
          <ul className="flex flex-col">
            {hidden.map((shelf) => (
              <li key={shelfKey(shelf)} className="flex items-center gap-2 py-1">
                <span className="min-w-0 flex-1 truncate">{humanizeTitle(shelf.name)}</span>
                <Button size="sm" onClick={() => onHide(shelf, false)}>
                  Show
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {unsent > 0 && (
        <p className="text-ui text-ink-2">{plural(unsent, "review", "reviews")} not sent to your computer yet.</p>
      )}
      <p className="text-caption text-ink-3">
        The first shelves here keep their cards on the phone, so they work offline. Reviews are sent when the phone
        connects, and merge with reviews made on your computer.
      </p>
    </section>
  )
}

function ShelfList({
  shelves,
  left,
  synced,
  notice,
  onOpen,
  onHide,
}: {
  shelves: Shelf[]
  left: (shelf: Shelf) => ShelfLeft
  synced: boolean
  notice: { shelf: string; text: string } | null
  onOpen: (shelf: Shelf) => void
  onHide: (shelf: Shelf, hidden: boolean) => void
}) {
  return (
    <ul className="flex flex-col">
      {shelves.map((shelf) => {
        const now = left(shelf)
        const said = notice?.shelf === shelfKey(shelf) ? notice.text : null
        return (
          <li key={shelfKey(shelf)} className="flex flex-wrap items-center gap-1 border-t border-hairline first:border-t-0">
            <Button
              variant="ghost"
              onClick={() => onOpen(shelf)}
              className="h-auto min-h-14 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 whitespace-normal rounded-none px-0 py-2 text-left"
            >
              <span className="w-full truncate text-body font-semibold text-ink-1">{humanizeTitle(shelf.name)}</span>
              <span className="text-caption font-normal text-ink-3">
                {KIND[shelf.kind]} · {counts(now)}
                {!now.saved && !synced ? " · not on this phone yet" : ""}
              </span>
            </Button>
            <IconButton label={`Hide ${humanizeTitle(shelf.name)} on this phone`} {...TOUCH} onClick={() => onHide(shelf, true)}>
              <EyeOff />
            </IconButton>
            {said && (
              <Notice tone="info" className="mb-2 w-full">
                {said}
              </Notice>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * One sitting with the cards due: the question, then the answer and four ratings. A card rated
 * Again comes round once more at the end; each rating is kept on the phone as it is made.
 */
export function Review({
  title,
  cards,
  more,
  onRate,
  onMore,
  onClose,
}: {
  title: string
  cards: CachedCard[]
  /** The shelf's cards left after this sitting, for Keep going. */
  more: () => number
  onRate: (cardId: string, rating: CardRating) => void
  onMore: () => void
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
          {title}
          <span className="font-normal text-ink-3"> · {card ? `${queue.length} left` : "done"}</span>
        </h2>
      </header>
      {card ? (
        <>
          <div className="flex flex-1 flex-col gap-4">
            {(card.isNew || card.sectionHeading) && (
              <p className="flex items-center gap-2 text-caption text-ink-3">
                {card.isNew && <Badge variant="info">New</Badge>}
                {card.sectionHeading}
              </p>
            )}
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
          {more() > 0 && (
            <Button variant="primary" size="md" className="h-11" onClick={onMore}>
              Keep going ({more()} left)
            </Button>
          )}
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
