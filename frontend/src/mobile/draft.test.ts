import { describe, expect, it } from "vitest"

import { parseDraft } from "./draft"

const SERVER = "https://mac.tail.ts.net"
const draft = { server: SERVER, note: null, attach: { documentId: "d1", sectionId: null }, title: "", content: "half a thought" }

describe("parseDraft", () => {
  it("restores this server's draft", () => {
    expect(parseDraft(JSON.stringify(draft), SERVER)).toEqual(draft)
  })

  it("leaves another server's draft alone", () => {
    expect(parseDraft(JSON.stringify(draft), "https://other.tail.ts.net")).toBeNull()
  })

  it("is null for nothing kept or something unreadable", () => {
    expect(parseDraft(null, SERVER)).toBeNull()
    expect(parseDraft("{oops", SERVER)).toBeNull()
    expect(parseDraft(JSON.stringify({ server: SERVER, content: 3 }), SERVER)).toBeNull()
  })
})
