import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { CachedCard } from "./cache"
import { Review, StudyHome } from "./Study"

vi.mock("./back", () => ({ useBack: () => undefined }))

const card = (fields: Partial<CachedCard>): CachedCard => ({
  id: "c1",
  question: "What is a tensor?",
  answer: "An array of numbers.",
  clozeText: null,
  documentId: "d1",
  sectionHeading: "2.1 Data",
  order: 0,
  ...fields,
})

describe("phone Study (#458)", () => {
  it("shows a card's question and keeps its answer until asked", () => {
    const html = renderToStaticMarkup(<Review cards={[card({})]} onRate={() => {}} onClose={() => {}} />)
    expect(html).toContain("What is a tensor?")
    expect(html).toContain("2.1 Data")
    expect(html).toContain("Show answer")
    expect(html).not.toContain("An array of numbers.")
    expect(html).not.toContain(">Again<")
  })

  it("draws a cloze card's blanks hidden", () => {
    const html = renderToStaticMarkup(
      <Review cards={[card({ clozeText: "A {{tensor}} is an array." })]} onRate={() => {}} onClose={() => {}} />,
    )
    expect(html).toContain("[...]")
    expect(html).not.toContain(">tensor<")
  })

  it("says how many are due, and what is still to send", () => {
    const html = renderToStaticMarkup(<StudyHome due={3} unsent={1} synced onStart={() => {}} />)
    expect(html).toContain("3 cards to review")
    expect(html).toContain("1 review not sent to your computer yet.")
    expect(renderToStaticMarkup(<StudyHome due={0} unsent={0} synced onStart={() => {}} />)).toContain(
      "Nothing to review now.",
    )
  })
})
