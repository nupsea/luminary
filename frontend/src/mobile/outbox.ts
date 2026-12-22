import { ApiError, apiFetch } from "@/lib/apiClient"

import type { CachedNote, NoteDraft, OutboxEntry, ReadingCache } from "./cache"
import { isUnreachable, type NoteFields, toCachedNote } from "./sync"

/** A note as the phone shows it: the server's copy with the phone's unsent writes over it. */
export interface PhoneNote {
  id: string
  documentId: string | null
  sectionId: string | null
  title: string | null
  content: string
  /** The revision the phone's next edit is made against; null until the server has the note. */
  rev: number | null
  updatedAt: string
  unsent: boolean
  error: string | null
}

export type NoteWrite =
  | { kind: "create"; draft: NoteDraft }
  | { kind: "update"; noteId: string; baseRev: number | null; draft: NoteDraft }
  | { kind: "delete"; noteId: string; baseRev: number | null }

const LOCAL = "local:"

const isLocalId = (id: string) => id.startsWith(LOCAL)

function newEntry(server: string, now: string, fields: Pick<OutboxEntry, "op" | "noteId" | "baseRev" | "draft">): OutboxEntry {
  return { server, key: crypto.randomUUID(), attempted: false, queuedAt: now, copyOf: null, error: null, ...fields }
}

/**
 * The outbox change one write makes. A write folds into the note's last entry while that entry
 * has never been sent; once it may have reached the server it is left as it is and the write
 * queues behind it. A delete of a note the server never had removes its entries instead.
 */
function planWrite(
  entries: OutboxEntry[],
  server: string,
  write: NoteWrite,
  now: string,
): { put: OutboxEntry[]; remove: number[]; noteId: string } {
  if (write.kind === "create") {
    const noteId = `${LOCAL}${crypto.randomUUID()}`
    return { put: [newEntry(server, now, { op: "create", noteId, baseRev: null, draft: write.draft })], remove: [], noteId }
  }
  const own = entries.filter((e) => e.server === server && e.noteId === write.noteId)
  // A create never sent, or refused, means the server does not have the note.
  const unheld = own.some((e) => e.op === "create" && (!e.attempted || e.error !== null))
  if (write.kind === "update") {
    const last = own.at(-1)
    if (last && (!last.attempted || last.error !== null) && last.op !== "delete") {
      const draft = { ...last.draft!, content: write.draft.content, title: write.draft.title ?? last.draft!.title }
      // An edit of a refused note asks again, as a new request.
      const retry = last.error !== null ? { key: crypto.randomUUID(), attempted: false, error: null } : {}
      return { put: [{ ...last, ...retry, draft, queuedAt: now }], remove: [], noteId: write.noteId }
    }
    const entry = newEntry(server, now, { op: "update", noteId: write.noteId, baseRev: write.baseRev, draft: write.draft })
    return { put: [entry], remove: [], noteId: write.noteId }
  }
  if (unheld) return { put: [], remove: own.map((e) => e.seq!), noteId: write.noteId }
  const remove = own.filter((e) => !e.attempted).map((e) => e.seq!)
  const entry = newEntry(server, now, { op: "delete", noteId: write.noteId, baseRev: write.baseRev, draft: null })
  return { put: [entry], remove, noteId: write.noteId }
}

export async function queueWrite(cache: ReadingCache, server: string, write: NoteWrite): Promise<string> {
  const plan = planWrite(await cache.outbox(), server, write, new Date().toISOString())
  await cache.commitOutbox({ put: plan.put, remove: plan.remove })
  return plan.noteId
}

/**
 * The notes list as the phone shows it. Entries for another server are left out: they are
 * shown apart, as notes this phone holds but cannot send here.
 */
export function notesView(notes: CachedNote[], entries: OutboxEntry[], server: string): PhoneNote[] {
  const byId = new Map<string, PhoneNote>(
    notes.map((n) => [n.id, { ...n, unsent: false, error: null }]),
  )
  for (const entry of entries) {
    if (entry.server !== server) continue
    const note = byId.get(entry.noteId)
    if (entry.op === "delete") {
      byId.delete(entry.noteId)
    } else if (entry.op === "create") {
      const d = entry.draft!
      byId.set(entry.noteId, {
        id: entry.noteId,
        documentId: d.documentId,
        sectionId: d.sectionId,
        title: d.title,
        content: d.content,
        rev: null,
        updatedAt: entry.queuedAt,
        unsent: true,
        error: entry.error,
      })
    } else if (note) {
      const d = entry.draft!
      byId.set(entry.noteId, {
        ...note,
        title: d.title ?? note.title,
        content: d.content,
        updatedAt: entry.queuedAt,
        unsent: true,
        error: entry.error,
      })
    }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export interface DrainResult {
  sent: number
  /** What the user should know: a write kept as a copy, or a delete that did not happen. */
  notices: string[]
}

/** Not sent now, worth trying again later: the server is away, busy or failed. */
class TryLater extends Error {}

/** A 409 that carries the server's note is a revision conflict; without one, a retry in flight. */
function conflictNote(err: ApiError): NoteFields | null {
  try {
    return (JSON.parse(err.body) as { note?: NoteFields }).note ?? null
  } catch {
    return null
  }
}

function refusal(err: ApiError): string {
  try {
    const detail = (JSON.parse(err.body) as { detail?: unknown }).detail
    if (typeof detail === "string") return detail
  } catch {
    // not JSON
  }
  return `The server refused it (HTTP ${err.status}).`
}

async function send(entry: OutboxEntry): Promise<NoteFields | null> {
  const id = encodeURIComponent(entry.noteId)
  const d = entry.draft
  const [path, init] =
    entry.op === "create"
      ? ["/notes", {
          method: "POST",
          body: { content: d!.content, title: d!.title, document_id: d!.documentId, section_id: d!.sectionId },
        }]
      : entry.op === "update"
        ? [`/notes/${id}`, {
            method: "PATCH",
            // A title sent is a manual one; left out, the server's own title stays.
            body: { content: d!.content, rev: entry.baseRev, ...(d!.title === null ? {} : { title: d!.title }) },
          }]
        : [`/notes/${id}`, { method: "DELETE", params: entry.baseRev === null ? undefined : { rev: entry.baseRev } }]
  const res = await apiFetch(path, { ...init, headers: { "Idempotency-Key": entry.key } })
  if (!res.ok) throw new ApiError(res.status, res.statusText, await res.text().catch(() => ""))
  return res.status === 204 ? null : ((await res.json()) as NoteFields)
}

function preview(entry: OutboxEntry): string {
  const text = (entry.draft?.title || entry.draft?.content || "").trim().split("\n")[0]
  return text.length > 40 ? `"${text.slice(0, 40)}..."` : `"${text}"`
}

/**
 * Send this server's queued writes, oldest first (#455). Each carries its own Idempotency-Key,
 * so a write the server took before a crash or a lost reply is answered, not done twice. A
 * write is never dropped for a conflict: an edit the server's note moved past, or an edit of a
 * note deleted elsewhere, becomes a new note with the phone's text.
 */
export async function drainOutbox(cache: ReadingCache, server: string): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, notices: [] }
  for (;;) {
    const entries = (await cache.outbox()).filter((e) => e.server === server)
    // A write waits behind its note's create, and is held with it if the create was refused.
    const entry = entries.find((e) => !e.error && (e.op === "create" || !isLocalId(e.noteId)))
    if (!entry) return result
    try {
      await settle(cache, entry, entries, result)
    } catch (err) {
      if (err instanceof TryLater) return result
      throw err
    }
  }
}

async function settle(cache: ReadingCache, entry: OutboxEntry, entries: OutboxEntry[], result: DrainResult): Promise<void> {
  if (!entry.attempted) {
    entry.attempted = true
    await cache.commitOutbox({ put: [entry] })
  }
  const later = entries.filter((e) => e.seq! > entry.seq! && e.noteId === entry.noteId)
  let reply: NoteFields | null
  try {
    reply = await send(entry)
  } catch (err) {
    if (isUnreachable(err)) throw new TryLater()
    if (!(err instanceof ApiError)) throw err
    if (err.status === 401) throw err
    if (err.status >= 500 || (err.status === 409 && !conflictNote(err))) throw new TryLater()
    const current = err.status === 409 ? conflictNote(err) : null
    if ((err.status === 409 || err.status === 404) && entry.op !== "create") {
      const note = current ? toCachedNote(current) : undefined
      if (entry.op === "delete") {
        if (current) result.notices.push(`A note you deleted was changed on your computer, so it was kept.`)
        await cache.commitOutbox({ remove: [entry.seq!], note, dropNote: current ? undefined : entry.noteId })
        return
      }
      // The phone's text goes in as a new note, and the edits queued after it follow it there.
      const copyId = `${LOCAL}${crypto.randomUUID()}`
      const base = note ?? null
      const copy: OutboxEntry = {
        ...entry,
        op: "create",
        noteId: copyId,
        key: `${entry.key}:copy`,
        attempted: false,
        baseRev: null,
        copyOf: entry.noteId,
        draft: {
          ...entry.draft!,
          title: `Phone copy${entry.draft!.title ? `: ${entry.draft!.title}` : ""}`,
          documentId: entry.draft!.documentId ?? base?.documentId ?? null,
          sectionId: entry.draft!.sectionId ?? base?.sectionId ?? null,
        },
      }
      const moved = later.map((e) => ({ ...e, noteId: copyId, baseRev: null }))
      result.notices.push(
        current
          ? `${preview(entry)} changed on your computer too; your version was saved as a separate note.`
          : `${preview(entry)} was deleted on your computer; your version was saved as a new note.`,
      )
      await cache.commitOutbox({ put: [copy, ...moved], note, dropNote: current ? undefined : entry.noteId })
      return
    }
    await cache.commitOutbox({ put: [{ ...entry, error: refusal(err) }] })
    return
  }
  result.sent++
  if (entry.op === "delete") {
    await cache.commitOutbox({ remove: [entry.seq!], dropNote: entry.noteId })
    return
  }
  const note = toCachedNote(reply!)
  // Later writes were made after this one, so they follow its id and the revision it made.
  const rebased = later.map((e) => ({ ...e, noteId: note.id, baseRev: note.rev }))
  await cache.commitOutbox({ remove: [entry.seq!], put: rebased, note })
}

/** Entries this phone holds for a server other than the one it is paired with. */
export function heldElsewhere(entries: OutboxEntry[], server: string): OutboxEntry[] {
  return entries.filter((e) => e.server !== server && e.op !== "delete")
}

/** Entries the server refused outright, for the user to copy or discard. */
export function refused(entries: OutboxEntry[], server: string): OutboxEntry[] {
  return entries.filter((e) => e.server === server && e.error !== null)
}

/** Remove a note's unsent writes: the user discarded them. */
export async function discard(cache: ReadingCache, noteIds: Set<string>, server?: string): Promise<void> {
  const remove = (await cache.outbox())
    .filter((e) => noteIds.has(e.noteId) && (server === undefined || e.server === server))
    .map((e) => e.seq!)
  await cache.commitOutbox({ remove })
}
