// What the pairing QR code carries (#535): the server a phone should reach and the one-time
// code. Settings > Devices writes it; the phone reads it and refuses anything but an https server.

const VERSION = 1

export interface PairingInvite {
  server: string
  code: string
}

export function pairingPayload(invite: PairingInvite): string {
  return JSON.stringify({ luminary: VERSION, server: invite.server, code: invite.code })
}

/** The invite a scanned text holds, or null when it is not a Luminary pairing code. */
export function parsePairingPayload(text: string): PairingInvite | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null) return null
  const { luminary, server, code } = data as Record<string, unknown>
  if (luminary !== VERSION || typeof server !== "string" || typeof code !== "string") return null
  let url: URL
  try {
    url = new URL(server)
  } catch {
    return null
  }
  // A token must never cross a network in clear (I-87).
  if (url.protocol !== "https:" || !code.trim()) return null
  return { server: url.origin, code: code.trim() }
}
