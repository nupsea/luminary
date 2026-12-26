// Whether a phone given this pairing code's address would reach the app that issued the code.
// A code lives only in the process that showed it, so an address Tailscale forwards to another
// app on this computer (the desktop app beside `make dev`, say) is refused there as "not valid".

export interface PairingReach {
  server?: string | null
  serving?: boolean | null
  port?: number | null
  serve_ports?: number[]
}

/** Why no QR code should be shown for this address, or null when it leads here or is unknown. */
export function unreachableReason(code: PairingReach): string | null {
  if (!code.server || code.serving !== false) return null
  const fix = code.port != null ? `run tailscale serve --bg ${code.port} here` : "run tailscale serve here"
  const others = (code.serve_ports ?? []).filter((p) => p !== code.port)
  if (others.length > 0) {
    const where = others.map((p) => `port ${p}`).join(" and ")
    return (
      `${code.server} leads to ${where}, another app on this computer, not to this one. ` +
      `A phone would be refused there. Pair from that app, or ${fix}, then Show a new code.`
    )
  }
  return `Tailscale does not forward ${code.server} to this app yet: ${fix}, then Show a new code.`
}
