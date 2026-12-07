import { describe, expect, it } from "vitest"

import { pairingPayload, parsePairingPayload } from "./pairingQr"

const invite = { server: "https://mac.tail1234.ts.net", code: "ABCD-EFGH" }

describe("pairing QR payload", () => {
  it("round-trips an invite", () => {
    expect(parsePairingPayload(pairingPayload(invite))).toEqual(invite)
  })

  it("keeps only the server's origin", () => {
    const text = JSON.stringify({ luminary: 1, server: "https://mac.tail1234.ts.net/api/", code: "ABCD-EFGH" })
    expect(parsePairingPayload(text)?.server).toBe("https://mac.tail1234.ts.net")
  })

  it.each([
    ["plain http", JSON.stringify({ luminary: 1, server: "http://mac.tail1234.ts.net", code: "ABCD-EFGH" })],
    ["another version", JSON.stringify({ luminary: 2, server: invite.server, code: invite.code })],
    ["no code", JSON.stringify({ luminary: 1, server: invite.server, code: "  " })],
    ["not an address", JSON.stringify({ luminary: 1, server: "mac", code: invite.code })],
    ["some other QR code", "https://example.com/menu"],
    ["a JSON value that is not an object", "42"],
  ])("refuses %s", (_name, text) => {
    expect(parsePairingPayload(text)).toBeNull()
  })
})
