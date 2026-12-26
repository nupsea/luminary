import { describe, expect, it } from "vitest"

import { serveCommand, unreachableReason } from "./pairingReach"

const SERVER = "https://mac.tail1234.ts.net"

describe("unreachableReason", () => {
  it("is null when Tailscale forwards the address here", () => {
    expect(unreachableReason({ server: SERVER, serving: true, port: 7820, serve_ports: [7820] })).toBeNull()
  })

  it("is null when Tailscale could not be asked, as in a container", () => {
    expect(unreachableReason({ server: SERVER, serving: null })).toBeNull()
    expect(unreachableReason({ server: SERVER })).toBeNull()
  })

  it("is null when there is no address to put in a QR code", () => {
    expect(unreachableReason({ server: null, serving: false })).toBeNull()
  })

  it("names the other app's port when the address leads there", () => {
    const reason = unreachableReason({ server: SERVER, serving: false, port: 7820, serve_ports: [57699] })
    expect(reason).toContain("leads to port 57699")
    // Its own https port: plain `--bg 7820` would take 443 from the other app.
    expect(reason).toContain("tailscale serve --bg --https=8443 7820")
  })

  it("says what to run when nothing is forwarded", () => {
    const reason = unreachableReason({ server: SERVER, serving: false, port: 7820, serve_ports: [] })
    expect(reason).toBe(
      `Tailscale does not forward ${SERVER} to this app yet: run tailscale serve --bg 7820 here, then Show a new code.`,
    )
  })
})

describe("serveCommand", () => {
  it("serves on 443 when nothing else is served", () => {
    expect(serveCommand(7820)).toBe("tailscale serve --bg 7820")
    expect(serveCommand(7820, [7820])).toBe("tailscale serve --bg 7820")
  })

  it("takes a port of its own beside another app", () => {
    expect(serveCommand(7820, [57699])).toBe("tailscale serve --bg --https=8443 7820")
  })
})
