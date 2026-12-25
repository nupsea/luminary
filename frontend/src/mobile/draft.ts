import type { Attachment } from "./Notes"
import type { PhoneNote } from "./outbox"

/** A note being written, kept on the phone until it is saved: the OS may end a backgrounded app. */
export interface Draft {
  server: string
  note: PhoneNote | null
  attach: Attachment | null
  title: string
  content: string
}

const KEY = "luminary-phone-draft"

/** The kept draft for this server; another server's waits for a pairing with that one. */
export function parseDraft(raw: string | null, server: string): Draft | null {
  try {
    const d = JSON.parse(raw ?? "null") as Draft | null
    if (!d || d.server !== server || typeof d.content !== "string" || typeof d.title !== "string") return null
    return { server, note: d.note ?? null, attach: d.attach ?? null, title: d.title, content: d.content }
  } catch {
    return null
  }
}

export const takeDraft = (server: string) => parseDraft(localStorage.getItem(KEY), server)
export const keepDraft = (draft: Draft) => localStorage.setItem(KEY, JSON.stringify(draft))
export const dropDraft = () => localStorage.removeItem(KEY)
