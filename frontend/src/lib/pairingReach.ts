// Whether a phone given this pairing code's address would reach the app that issued the code.
// A code lives only in the process that showed it, so an address Tailscale forwards to another
// app on this computer (the desktop app beside `make dev`, say) is refused there as "not valid".

export interface PairingReach {
  server?: string | null
  serving?: boolean | null
  port?: number | null
  serve_ports?: number[]
}

// The https port a second app takes beside the one holding 443 (`make luminary TAILSCALE=1`).
const SECOND_HTTPS_PORT = 8443

/**
 * The command that makes Tailscale forward to this app. When another app already holds the
 * address, plain `tailscale serve --bg PORT` would take 443 from it and cut off the phones
 * paired there, so this app gets a port of its own.
 */
export function serveCommand(port: number, servePorts: readonly number[] = []): string {
  const taken = servePorts.some((p) => p !== port)
  return taken ? `tailscale serve --bg --https=${SECOND_HTTPS_PORT} ${port}` : `tailscale serve --bg ${port}`
}

/** Why no QR code should be shown for this address, or null when it leads here or is unknown. */
export function unreachableReason(code: PairingReach): string | null {
  if (!code.server || code.serving !== false) return null
  const fix =
    code.port != null ? `run ${serveCommand(code.port, code.serve_ports)} here` : "run tailscale serve here"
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
