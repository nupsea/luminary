import { useEffect, useRef, useState } from "react"

import type { ReadingCache } from "./cache"

/**
 * Object URLs for the covers the phone holds of *documentIds*, read from IndexedDB; a document
 * whose server has no cover maps to null, and one not yet asked for is absent. As the ids move,
 * a cover still shown keeps its URL and one no longer shown is revoked. *revision* says more
 * were saved.
 */
export function useHeldCovers(
  cache: ReadingCache | null,
  documentIds: string[],
  revision: number,
): Map<string, string | null> {
  const key = [...new Set(documentIds)].sort().join("\n")
  const [urls, setUrls] = useState<Map<string, string | null>>(new Map())
  const made = useRef(new Map<string, string | null>())

  useEffect(() => {
    if (!cache) return
    let live = true
    void (async () => {
      const wanted = key ? key.split("\n") : []
      const have = made.current
      // A cover asked for again: one held as "none" may have arrived since.
      const missing = wanted.filter((id) => !have.get(id))
      const covers = missing.length > 0 ? await cache.covers(missing) : []
      if (!live) return
      const keep = new Set(wanted)
      for (const [id, url] of have) {
        if (keep.has(id)) continue
        if (url) URL.revokeObjectURL(url)
        have.delete(id)
      }
      for (const cover of covers) {
        if (have.get(cover.documentId)) continue
        have.set(
          cover.documentId,
          cover.bytes ? URL.createObjectURL(new Blob([cover.bytes], { type: cover.type })) : null,
        )
      }
      setUrls(new Map(have))
    })()
    return () => {
      live = false
    }
  }, [cache, key, revision])

  useEffect(() => {
    const held = made.current
    return () => {
      for (const url of held.values()) if (url) URL.revokeObjectURL(url)
      held.clear()
    }
  }, [])

  return urls
}
