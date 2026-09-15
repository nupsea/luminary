import { describe, expect, it } from "vitest"

import {
  claimLocus,
  claimToCitation,
  droppedClaimsNote,
  excerptForDisplay,
  type BriefClaim,
} from "./brief"

describe("excerptForDisplay", () => {
  it("shows a link as its text, as the reading pane does", () => {
    expect(
      excerptForDisplay("a running [marimo notebook](https://github.com/marimo-team/marimo) session"),
    ).toBe("a running marimo notebook session")
  })

  it("drops emphasis markers and keeps the words", () => {
    expect(excerptForDisplay("**Data engineering.** Have your agent drop agents *inside* it")).toBe(
      "Data engineering. Have your agent drop agents inside it",
    )
  })

  it("keeps inline code's contents, which stripMarkdown deletes", () => {
    expect(excerptForDisplay("call `retrieve(q, k=10)` first")).toBe("call retrieve(q, k=10) first")
  })

  it("leaves identifiers with underscores and a bare multiplication alone", () => {
    expect(excerptForDisplay("read_text_file and some_var_name, then 2 * 3 * 4")).toBe(
      "read_text_file and some_var_name, then 2 * 3 * 4",
    )
  })
})

const base: BriefClaim = {
  text: "Leaders append entries.",
  chunk_id: "c1",
  excerpt: "... Leaders append entries and followers acknowledge them ...",
  section_heading: "Replication",
  page: 0,
}

describe("claimToCitation", () => {
  it("marks the excerpt's words without its elision dots", () => {
    const c = claimToCitation({ ...base, section_id: "s1" }, "d1", "Consensus")
    expect(c.section_preview_snippet).toBe("Leaders append entries and followers acknowledge them")
    expect(c.document_id).toBe("d1")
    expect(c.section_id).toBe("s1")
  })

  it("carries no locus it was not given", () => {
    const c = claimToCitation(base, "d1", "Consensus")
    expect([c.section_id, c.pdf_page_number, c.start_time]).toEqual([null, null, null])
  })
})

describe("claimLocus", () => {
  it("names the moment for a recording", () => {
    expect(claimLocus({ ...base, start_time: 862.5, pdf_page_number: 3 })).toBe("14:22")
  })

  it("names the printed page for a paginated document", () => {
    expect(claimLocus({ ...base, pdf_page_number: 41, pdf_page_label: "19" })).toBe("p.19")
  })

  it("falls back to the section heading", () => {
    expect(claimLocus(base)).toBe("Replication")
  })

  it("invents nothing when the source has no locus", () => {
    expect(claimLocus({ ...base, section_heading: "" })).toBeNull()
  })
})

describe("droppedClaimsNote", () => {
  it("is silent when every proposed point was kept", () => {
    expect(droppedClaimsNote({ claims: [base], claims_proposed: 1, claims_unresolved: 0 })).toBeNull()
  })

  it("names a point that named no passage", () => {
    expect(droppedClaimsNote({ claims: [base], claims_proposed: 2, claims_unresolved: 1 })).toBe(
      "Left out: 1 point that named no passage.",
    )
  })

  it("names points that only repeated their quote apart from those that named none", () => {
    expect(droppedClaimsNote({ claims: [base], claims_proposed: 5, claims_unresolved: 1 })).toBe(
      "Left out: 1 point that named no passage, 3 points that only repeated their quote.",
    )
  })
})
