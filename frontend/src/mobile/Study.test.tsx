import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { CachedCard } from "./cache"
import { Review, type ShelfLeft, StudyHome } from "./Study"
import type { Shelf } from "./studyShelves"

vi.mock("./back", () => ({ useBack: () => undefined }))

const card = (fields: Partial<CachedCard>): CachedCard => ({
  id: "c1",
  question: "What is a tensor?",
  answer: "An array of numbers.",
  clozeText: null,
  documentId: "d1",
  sectionHeading: "2.1 Data",
  isNew: false,
  ...fields,
})

const sitting = (cards: CachedCard[], more = 0) => (
  <Review title="d2l" cards={cards} more={() => more} onRate={() => {}} onMore={() => {}} onClose={() => {}} />
)

const shelf = (fields: Partial<Shelf>): Shelf => ({
  id: "d1",
  kind: "book",
  name: "Dive into Deep Learning",
  cards: 10,
  due: 3,
  new: 2,
  mature: 0,
  held: 0,
  ...fields,
})

interface HomeProps {
  shown?: Shelf[]
  hidden?: Shelf[]
  left?: (s: Shelf) => ShelfLeft
  unsent?: number
  synced?: boolean
  notice?: { shelf: string; text: string }
}

const home = (props: HomeProps) =>
  renderToStaticMarkup(
    <StudyHome
      shown={props.shown ?? []}
      hidden={props.hidden ?? []}
      left={props.left ?? ((s) => ({ due: s.due, new: s.new, saved: true }))}
      unsent={props.unsent ?? 0}
      synced={props.synced ?? true}
      notice={props.notice ?? null}
      onOpen={() => {}}
      onHide={() => {}}
    />,
  )

describe("phone Study (#458)", () => {
  it("shows a card's question and keeps its answer until asked", () => {
    const html = renderToStaticMarkup(sitting([card({})]))
    expect(html).toContain("What is a tensor?")
    expect(html).toContain("2.1 Data")
    expect(html).toContain("Show answer")
    expect(html).not.toContain("An array of numbers.")
    expect(html).not.toContain(">Again<")
  })

  it("draws a cloze card's blanks hidden", () => {
    const html = renderToStaticMarkup(sitting([card({ clozeText: "A {{tensor}} is an array." })]))
    expect(html).toContain("[...]")
    expect(html).not.toContain(">tensor<")
  })

  it("marks a new card as new", () => {
    expect(renderToStaticMarkup(sitting([card({ isNew: true })]))).toContain(">New<")
    expect(renderToStaticMarkup(sitting([card({})]))).not.toContain(">New<")
  })

  it("offers Keep going at the end only while the shelf has cards left", () => {
    expect(renderToStaticMarkup(sitting([], 7))).toContain("Keep going (7 left)")
    expect(renderToStaticMarkup(sitting([], 0))).not.toContain("Keep going")
  })

  it("lists each shelf with what it has left, and what is still to send", () => {
    const html = home({
      shown: [shelf({}), shelf({ id: "notes", kind: "notes", name: "Notes", due: 0, new: 4 })],
      unsent: 1,
    })
    expect(html).toContain("Dive into Deep Learning")
    expect(html).toContain("Book · 3 to review · 2 new")
    expect(html).toContain("Your notes · 4 new")
    expect(html).toContain("Hide Dive into Deep Learning on this phone")
    expect(html).toContain("1 review not sent to your computer yet.")
  })

  it("says when a shelf is done, or not saved while offline", () => {
    const done = home({ shown: [shelf({})], left: () => ({ due: 0, new: 0, saved: true }) })
    expect(done).toContain("Done for now")
    const away = home({ shown: [shelf({})], left: (s) => ({ due: s.due, new: s.new, saved: false }), synced: false })
    expect(away).toContain("not on this phone yet")
  })

  it("lists the first eight shelves and the rest under more", () => {
    const many = Array.from({ length: 11 }, (_, i) => shelf({ id: `d${i}`, name: `Book ${i}` }))
    const html = home({ shown: many })
    expect(html).toContain("3 more shelves")
    expect(html.indexOf("Book 7")).toBeLessThan(html.indexOf("3 more shelves"))
    expect(html.indexOf("Book 8")).toBeGreaterThan(html.indexOf("3 more shelves"))
    expect(home({ shown: many.slice(0, 8) })).not.toContain("more shel")
  })

  it("says a shelf's notice in that shelf's row", () => {
    const html = home({
      shown: [shelf({ id: "d1", name: "First" }), shelf({ id: "d2", name: "Second" })],
      notice: { shelf: "book:d2", text: "Connect once to save them." },
    })
    expect(html.indexOf("Connect once")).toBeGreaterThan(html.indexOf("Second"))
  })

  it("lists hidden shelves apart, to bring back", () => {
    const html = home({ hidden: [shelf({ name: "test-upload-7" })] })
    expect(html).toContain("Every shelf with cards is hidden.")
    expect(html).toContain("1 shelf hidden on this phone")
    // Named as the rest of the app names it, not by its file name.
    expect(html).toContain("Test Upload 7")
    expect(html).toContain(">Show<")
  })

  it("says when there is nothing to review, or nothing saved yet", () => {
    expect(home({})).toContain("Nothing to review now.")
    expect(home({ synced: false })).toContain("No cards saved yet.")
  })
})
