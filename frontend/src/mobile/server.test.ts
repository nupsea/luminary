import { describe, expect, it } from "vitest"

import { decodePairing, encodePairing, parseServer } from "./server"

describe("decodePairing", () => {
  const pairing = { server: "https://mac.tail1234.ts.net", token: "t0k3n", deviceId: "d1" }

  it("reads back what was stored", () => {
    expect(decodePairing(encodePairing(pairing))).toEqual(pairing)
  })

  it("treats a missing or damaged entry as no pairing", () => {
    expect(decodePairing(null)).toBeNull()
    expect(decodePairing("not json")).toBeNull()
    expect(decodePairing(JSON.stringify({ ...pairing, token: "" }))).toBeNull()
    expect(decodePairing(JSON.stringify({ server: pairing.server }))).toBeNull()
  })

  it("never sends the token to a cleartext server, even one written into the entry", () => {
    expect(decodePairing(JSON.stringify({ ...pairing, server: "http://192.168.1.20:7820" }))).toBeNull()
  })
})

describe("parseServer", () => {
  it("takes an https address, with or without the scheme, and puts the API under /api", () => {
    expect(parseServer("luminary.tail1234.ts.net")).toEqual({
      origin: "https://luminary.tail1234.ts.net",
      apiBase: "https://luminary.tail1234.ts.net/api",
    })
    expect(parseServer(" https://host.example/anything ")).toEqual({
      origin: "https://host.example",
      apiBase: "https://host.example/api",
    })
  })

  it("refuses plain http beyond loopback, which a phone would send in the clear", () => {
    expect(parseServer("http://192.168.1.20:7820")).toHaveProperty("error")
    expect(parseServer("http://localhost:7820")).toEqual({
      origin: "http://localhost:7820",
      apiBase: "http://localhost:7820/api",
    })
  })

  it("names an address it cannot read", () => {
    expect(parseServer("https://")).toEqual({ error: "That is not an address." })
  })
})
