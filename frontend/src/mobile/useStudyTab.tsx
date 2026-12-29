import { useMemo, useState } from "react"

import type { CachedCard, CachedDocument } from "./cache"
import { dueNow, shelfLeft } from "./reviews"
import { Review, type ShelfLeft } from "./Study"
import { arrangeShelves, reviewsDue, SESSION, type Shelf, shelfKey } from "./studyShelves"
import type { usePhoneLibrary } from "./usePhoneLibrary"

type PhoneLibrary = Pick<
  ReturnType<typeof usePhoneLibrary>,
  "shelves" | "shelfCards" | "choices" | "reviews" | "review" | "hideShelf" | "openShelf"
>

/**
 * The Study tab's state: the shelves in the order shown, what each has left, and the sitting
 * open, if any. A sitting takes `SESSION` cards of one shelf, due reviews first.
 */
export function useStudyTab(lib: PhoneLibrary, server: string, docs: CachedDocument[]) {
  const [sitting, setSitting] = useState<{
    shelf: Shelf
    cards: CachedCard[]
    round: number
  } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const starred = useMemo(() => new Set(docs.filter((d) => d.favorite).map((d) => d.id)), [docs])
  const { shown, hidden } = useMemo(
    () => arrangeShelves(lib.shelves, lib.choices, starred),
    [lib.shelves, lib.choices, starred],
  )

  const left = (shelf: Shelf): ShelfLeft => {
    const entry = lib.shelfCards.get(shelfKey(shelf))
    if (!entry) return { due: shelf.due, new: shelf.new, saved: false }
    const now = shelfLeft(entry, lib.reviews, server)
    return { due: now.due, new: now.new, saved: true }
  }
  const cardsLeft = (shelf: Shelf) => dueNow(lib.shelfCards.get(shelfKey(shelf))?.cards ?? [], lib.reviews, server)

  async function open(shelf: Shelf) {
    setNotice(null)
    const got = await lib.openShelf(shelf)
    if ("notice" in got) return setNotice(got.notice)
    const cards = dueNow(got.cards, lib.reviews, server)
    if (cards.length === 0) return setNotice(`Nothing left on ${shelf.name} until the phone syncs again.`)
    setSitting((s) => ({
      shelf,
      cards: cards.slice(0, SESSION),
      round: (s?.round ?? 0) + 1,
    }))
  }

  const review = sitting && (
    <Review
      key={sitting.round}
      title={sitting.shelf.name}
      cards={sitting.cards}
      more={() => cardsLeft(sitting.shelf).length}
      onRate={(id, rating) => void lib.review(id, rating)}
      onMore={() => void open(sitting.shelf)}
      onClose={() => setSitting(null)}
    />
  )

  return {
    review,
    reviewsDue: reviewsDue(shown, left),
    home: {
      shown,
      hidden,
      left,
      notice,
      onOpen: (s: Shelf) => void open(s),
      onHide: lib.hideShelf,
    },
  }
}
