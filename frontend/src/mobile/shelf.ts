import type { CachedDocument } from "./cache"

/** Which documents the library shows: all, the starred ones, or those saved for offline reading. */
export type Shelf = "all" | "favorites" | "phone"
export type Sort = "added" | "opened" | "title"
export type Layout = "grid" | "list"

/** How many documents the Recently opened row holds. */
const RECENT_COUNT = 10

const byTitle = new Intl.Collator(undefined, { sensitivity: "base", numeric: true })

/** The documents opened on this phone, last opened first. */
export function recentlyOpened(
  docs: CachedDocument[],
  opened: Map<string, string>,
  count = RECENT_COUNT,
): CachedDocument[] {
  return docs
    .filter((doc) => opened.has(doc.id))
    .sort((a, b) => opened.get(b.id)!.localeCompare(opened.get(a.id)!))
    .slice(0, count)
}

export function favoritesOf(docs: CachedDocument[]): CachedDocument[] {
  return docs.filter((doc) => doc.favorite === true)
}

/** The documents a shelf, a search and a sort leave, in order. `docs` comes newest first. */
export function shelve(
  docs: CachedDocument[],
  { shelf, sort, query, saved, opened }: {
    shelf: Shelf
    sort: Sort
    query: string
    saved: Set<string>
    opened: Map<string, string>
  },
): CachedDocument[] {
  const q = query.trim().toLowerCase()
  const shown = docs.filter(
    (doc) =>
      (shelf !== "favorites" || doc.favorite === true) &&
      (shelf !== "phone" || saved.has(doc.id)) &&
      (!q || doc.title.toLowerCase().includes(q)),
  )
  if (sort === "title") return shown.sort((a, b) => byTitle.compare(a.title, b.title))
  if (sort === "opened") {
    // Opened ones first, last opened first; the rest stay newest first after them.
    const at = (doc: CachedDocument) => opened.get(doc.id) ?? ""
    return shown.sort((a, b) => at(b).localeCompare(at(a)))
  }
  return shown
}

/** The line under a tile's title: what it is and how long. */
export function tileLine(doc: CachedDocument, kindLabel: string): string {
  const size =
    (doc.pageCount ?? 0) > 0
      ? `${doc.pageCount} ${doc.pageCount === 1 ? "page" : "pages"}`
      : doc.wordCount > 0
        ? `${doc.wordCount.toLocaleString()} words`
        : ""
  return [kindLabel, size].filter(Boolean).join(" · ")
}

const LAYOUT_KEY = "luminary.phone.library"

/** The library's last layout and sort, kept on the phone. */
export function loadShelfPrefs(storage: Pick<Storage, "getItem"> = localStorage): { layout: Layout; sort: Sort } {
  try {
    const raw = JSON.parse(storage.getItem(LAYOUT_KEY) ?? "{}") as { layout?: unknown; sort?: unknown }
    const layout: Layout = raw.layout === "list" ? "list" : "grid"
    const sort: Sort = raw.sort === "opened" || raw.sort === "title" ? raw.sort : "added"
    return { layout, sort }
  } catch {
    return { layout: "grid", sort: "added" }
  }
}

export function saveShelfPrefs(prefs: { layout: Layout; sort: Sort }, storage: Pick<Storage, "setItem"> = localStorage) {
  storage.setItem(LAYOUT_KEY, JSON.stringify(prefs))
}
