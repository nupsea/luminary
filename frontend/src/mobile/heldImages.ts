import { useEffect, useRef, useState } from "react"

import type { ReadingCache } from "./cache"

/**
 * Object URLs for the images the phone holds under *owner* (a document, or NOTE_IMAGES) at
 * *paths*, read from IndexedDB. A book can hold 75 MB of figures, so only what is drawn is
 * read: as *paths* moves, an image still named keeps its URL (it does not reload), one no
 * longer named is revoked, and a new one is read. *revision* says more were saved.
 */
export function useHeldImages(
  cache: ReadingCache,
  owner: string,
  revision: number,
  paths: string[],
): Map<string, string> {
  // The key is the paths' text, so a new array of the same paths reads nothing again.
  const key = [...new Set(paths)].sort().join("\n")
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  const made = useRef<{ owner: string; urls: Map<string, string> }>({ owner, urls: new Map() })

  useEffect(() => {
    let live = true
    void (async () => {
      const wanted = key ? key.split("\n") : []
      // Changed in place: the cleanup below holds this object.
      if (made.current.owner !== owner) {
        for (const url of made.current.urls.values()) URL.revokeObjectURL(url)
        made.current.urls.clear()
        made.current.owner = owner
      }
      const have = made.current.urls
      const missing = wanted.filter((path) => !have.has(path))
      const images = missing.length > 0 ? await cache.images(owner, missing) : []
      if (!live) return
      const keep = new Set(wanted)
      for (const [path, url] of have) {
        if (keep.has(path)) continue
        URL.revokeObjectURL(url)
        have.delete(path)
      }
      for (const image of images) {
        have.set(image.path, URL.createObjectURL(new Blob([image.bytes], { type: image.type })))
      }
      setUrls(new Map(have))
    })()
    return () => {
      live = false
    }
  }, [cache, owner, revision, key])

  useEffect(() => {
    const held = made.current
    return () => {
      for (const url of held.urls.values()) URL.revokeObjectURL(url)
      held.urls.clear()
    }
  }, [])

  return urls
}
