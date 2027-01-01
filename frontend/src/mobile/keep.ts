/**
 * What the phone saves without being opened: its favorites and its Recently opened row, text and
 * images, so they read with no connection. A document is otherwise saved the first time it is
 * opened here, and one starred on the computer was not on the phone until then.
 */

import type { CachedDocument, ReadingCache } from "./cache"
import { recentlyOpened } from "./shelf"
import { isRevoked, isUnknownHere, isUnreachable, saveDocumentImages, saveDocumentText, type Synced } from "./sync"

/** Stages whose sections exist; anything earlier has nothing to read yet. */
export const READABLE = new Set(["complete", "enriching"])

export interface KeepChoices {
  favorites: boolean
  recent: boolean
}

const KEY = "luminary.phone.keep.v1"
const DEFAULTS: KeepChoices = { favorites: true, recent: true }

export function loadKeep(): KeepChoices {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<KeepChoices> | null
    return {
      favorites: typeof raw?.favorites === "boolean" ? raw.favorites : DEFAULTS.favorites,
      recent: typeof raw?.recent === "boolean" ? raw.recent : DEFAULTS.recent,
    }
  } catch {
    return DEFAULTS
  }
}

export const storeKeep = (choices: KeepChoices) => localStorage.setItem(KEY, JSON.stringify(choices))

/** The documents the choices keep, readable ones only, favorites first. */
export function keptDocuments(docs: CachedDocument[], opened: Map<string, string>, choices: KeepChoices): CachedDocument[] {
  const picked = new Map<string, CachedDocument>()
  if (choices.favorites) for (const doc of docs) if (doc.favorite) picked.set(doc.id, doc)
  if (choices.recent) for (const doc of recentlyOpened(docs, opened)) picked.set(doc.id, doc)
  return [...picked.values()].filter((doc) => READABLE.has(doc.stage))
}

/**
 * Documents checked against the server since the app started, per opened store: a kept copy is
 * then only asked for again when the feed names it. Checking each once per start finishes a
 * pass a lost connection cut short, and costs one 304 per window of an unchanged document.
 */
const checked = new WeakMap<ReadingCache, Set<string>>()

export interface Keeping {
  done: number
  total: number
}

/**
 * Save or bring up to date each kept document the last sync may have changed, one at a time so
 * the phone's own reading and the computer stay answered. A document the server cannot send is
 * left as it was, to try at the next sync; a refused token or a lost connection stops the pass
 * and is thrown, as a sync's own failure would be.
 */
export async function keepOnPhone(
  cache: ReadingCache,
  kept: CachedDocument[],
  synced: Synced,
  onProgress: (keeping: Keeping | null) => void = () => {},
): Promise<number> {
  const seen = checked.get(cache) ?? new Set<string>()
  checked.set(cache, seen)
  const saved = await cache.savedIds()
  const due = kept.filter((doc) => !saved.has(doc.id) || synced.whole || synced.changed.has(doc.id) || !seen.has(doc.id))
  let done = 0
  try {
    for (const doc of due) {
      onProgress({ done, total: due.length })
      try {
        await saveDocumentImages(cache, await saveDocumentText(cache, doc.id))
        seen.add(doc.id)
      } catch (err) {
        if (isRevoked(err) || isUnknownHere(err) || isUnreachable(err)) throw err
        // Otherwise this one waits for the next sync; the rest are still kept.
      }
      done++
    }
  } finally {
    onProgress(null)
  }
  return done
}
