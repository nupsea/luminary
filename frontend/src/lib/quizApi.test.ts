import { describe, expect, it } from "vitest"

import { type Quiz, type RecallGrading, heldOutNote, nextUnanswered, suppliedNote } from "./quizApi"

const grading = (over: Partial<RecallGrading> = {}): RecallGrading => ({
  refused: null,
  credited: "",
  supplied_words: 0,
  score: 0,
  correct_points: [],
  missing_points: [],
  misconceptions: [],
  evidence: "",
  ...over,
})

describe("recall quiz", () => {
  it("asks the first question not yet answered", () => {
    const q = (position: number, answered: boolean) =>
      ({ position, answer: answered ? { outcome: "correct" } : null }) as Quiz["questions"][number]
    expect(nextUnanswered({ questions: [q(0, true), q(1, false)] } as Quiz)?.position).toBe(1)
    expect(nextUnanswered({ questions: [q(0, true)] } as Quiz)).toBeNull()
  })

  it("says why sections are held out, and nothing when none is", () => {
    expect(heldOutNote(0)).toBeNull()
    expect(heldOutNote(1)).toMatch(/^1 section is held out/)
    expect(heldOutNote(3)).toMatch(/^3 sections are held out/)
  })

  it("says what the grader set aside", () => {
    expect(suppliedNote(grading())).toBeNull()
    expect(suppliedNote(grading({ refused: "supplied", supplied_words: 40 }))).toMatch(/nothing of yours/)
    expect(suppliedNote(grading({ supplied_words: 24 }))).toMatch(/^24 words copied/)
  })
})
