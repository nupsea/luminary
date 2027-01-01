import { apiPost, configureTransport } from "@/lib/apiClient"

/** A Luminary server as the phone reaches it: its origin, and the API under it. */
export interface Server {
  origin: string
  apiBase: string
}

/** What the phone keeps in the keychain once paired (#535). */
export interface Pairing {
  server: string
  token: string
  deviceId: string
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

/**
 * The server a typed address names, or why it cannot be used. Beyond loopback only https is
 * accepted: a phone refuses cleartext, and the token must never cross a network in the clear
 * (#535). The API lives under /api on a server, as on the bundled app.
 */
export function parseServer(input: string): Server | { error: string } {
  let url: URL
  try {
    url = new URL(input.trim().includes("://") ? input.trim() : `https://${input.trim()}`)
  } catch {
    return { error: "That is not an address." }
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    return { error: "Use the server's https address, such as its Tailscale name." }
  }
  return { origin: url.origin, apiBase: `${url.origin}/api` }
}

/** The pairing a keychain entry holds, or null when it is missing or not one. */
export function decodePairing(text: string | null): Pairing | null {
  if (!text) return null
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null) return null
  const { server, token, deviceId } = data as Record<string, unknown>
  if (typeof server !== "string" || typeof token !== "string" || typeof deviceId !== "string") {
    return null
  }
  const parsed = parseServer(server)
  if ("error" in parsed || !token || !deviceId) return null
  return { server: parsed.origin, token, deviceId }
}

export function encodePairing(pairing: Pairing): string {
  return JSON.stringify(pairing)
}

interface PairResponse {
  device_id: string
  name: string
  token: string
}

/**
 * How long the phone waits for a server to start answering. A sleeping computer on the tailnet
 * leaves a request hanging, and one hung sync holds back every later one and the unsent notes.
 * A window of 200 sections on a busy server answers in a few seconds; 20 leaves it room.
 */
export const ANSWER_WITHIN_MS = 20_000

/** Trade a one-time code for this phone's token; nothing is sent but the code and the name. */
export async function pairWith(server: Server, code: string, name: string): Promise<Pairing> {
  configureTransport({ baseUrl: server.apiBase, answerWithinMs: ANSWER_WITHIN_MS })
  const paired = await apiPost<PairResponse>("/devices/pair", { code: code.trim(), name: name.trim() })
  return { server: server.origin, token: paired.token, deviceId: paired.device_id }
}

/** Point every request at the paired server, carrying this phone's token. */
export function serveFrom(pairing: Pairing): void {
  configureTransport({
    baseUrl: `${pairing.server}/api`,
    headers: () => ({ Authorization: `Bearer ${pairing.token}` }),
    answerWithinMs: ANSWER_WITHIN_MS,
  })
}
