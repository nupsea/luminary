import { HardDriveDownload, LayoutGrid, List, Sparkles, Star } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { KIND_TONE } from "@/components/library/kindTone"
import type { DocumentKind } from "@/components/library/types"
import { KIND_ICONS, KIND_LABELS } from "@/components/library/utils"
import { Button, IconButton } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { Notice } from "@/components/ui/notice"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { cn } from "@/lib/utils"

import { useBack } from "./back"
import type { CachedDocument, ReadingCache } from "./cache"
import { useHeldCovers } from "./heldCovers"
import { ListSearch } from "./ListSearch"
import {
  favoritesOf,
  loadShelfPrefs,
  recentlyOpened,
  saveShelfPrefs,
  type Shelf,
  shelve,
  type Sort,
  tileLine,
} from "./shelf"
import { TOUCH } from "./touch"

/** Tiles drawn at first; more as the end of the list scrolls near, so covers load as needed. */
const PAGE = 30

const SORTS: { value: Sort; label: string }[] = [
  { value: "added", label: "Newest" },
  { value: "opened", label: "Last opened" },
  { value: "title", label: "A to Z" },
]

interface ShelfProps {
  cache: ReadingCache | null
  docs: CachedDocument[]
  saved: Set<string>
  opened: Map<string, string>
  /** Counts the syncs that saved covers. */
  covers: number
  /** The library was listed and holds nothing, as opposed to not yet listed. */
  empty: boolean
  importing: (doc: CachedDocument) => boolean
  canOpen: (doc: CachedDocument) => boolean
  onOpen: (doc: CachedDocument) => void
  /** Resolves with what to tell the user when the star was not saved. */
  onStar: (doc: CachedDocument, favorite: boolean) => Promise<string | null>
}

/**
 * The phone's library as covers (#454): rows of what was opened last and what is starred, then
 * every document as a grid or a list, with a search, shelves and a sort. A star is the
 * computer's favorite, so both list the same.
 */
export function LibraryShelf(props: ShelfProps) {
  const { cache, docs, saved, opened, covers, empty } = props
  const [shelf, setShelf] = useState<Shelf>("all")
  const [query, setQuery] = useState("")
  const [prefs, setPrefs] = useState(loadShelfPrefs)
  // How far the list is drawn, for one shelf, search and sort: a new one starts at its top.
  const [drawnTo, setDrawnTo] = useState({ view: "", count: PAGE })
  const [pending, setPending] = useState<Map<string, boolean>>(new Map())
  const [starError, setStarError] = useState<string | null>(null)

  useEffect(() => saveShelfPrefs(prefs), [prefs])
  const viewKey = `${shelf}\n${prefs.sort}\n${query}`
  const limit = drawnTo.view === viewKey ? drawnTo.count : PAGE

  const favorite = (doc: CachedDocument) => pending.get(doc.id) ?? doc.favorite === true
  const view = docs.map((doc) => (pending.has(doc.id) ? { ...doc, favorite: pending.get(doc.id) } : doc))
  const browsing = shelf === "all" && !query.trim()
  const recent = browsing ? recentlyOpened(view, opened) : []
  const starred = favoritesOf(view)
  const shown = shelve(view, { shelf, sort: prefs.sort, query, saved, opened })
  const drawn = shown.slice(0, limit)
  const coverUrls = useHeldCovers(
    cache,
    [...recent, ...(browsing ? starred : []), ...drawn].map((d) => d.id),
    covers,
  )

  async function star(doc: CachedDocument) {
    const next = !favorite(doc)
    setStarError(null)
    setPending((p) => new Map(p).set(doc.id, next))
    const error = await props.onStar(doc, next)
    setPending((p) => {
      const left = new Map(p)
      left.delete(doc.id)
      return left
    })
    if (error) setStarError(error)
  }

  if (docs.length === 0) {
    return empty ? (
      <p className="text-ui text-ink-2">Nothing in this library yet. Add documents on your computer.</p>
    ) : null
  }

  const tile = (doc: CachedDocument, size: "row" | "grid" | "list") => (
    <DocumentTile
      doc={doc}
      size={size}
      cover={coverUrls.get(doc.id)}
      favorite={favorite(doc)}
      saved={saved.has(doc.id)}
      importing={props.importing(doc)}
      disabled={!props.canOpen(doc)}
      onOpen={() => props.onOpen(doc)}
      onStar={() => void star(doc)}
    />
  )

  return (
    <div className="flex flex-col gap-4">
      {!browsing && (
        <BackToAll
          onBack={() => {
            setShelf("all")
            setQuery("")
          }}
        />
      )}
      <ListSearch count={docs.length} label="Find a document" value={query} onChange={setQuery} />
      <div className="-mx-6 flex gap-2 overflow-x-auto px-6 pb-1" role="group" aria-label="Shelf">
        <Chip className="h-9" selected={shelf === "all"} onClick={() => setShelf("all")}>
          All
        </Chip>
        <Chip className="h-9" selected={shelf === "favorites"} count={starred.length} onClick={() => setShelf("favorites")}>
          <Star aria-hidden />
          Favorites
        </Chip>
        <Chip className="h-9" selected={shelf === "phone"} count={saved.size} onClick={() => setShelf("phone")}>
          <HardDriveDownload aria-hidden />
          On this phone
        </Chip>
      </div>
      {starError && (
        <Notice
          tone="caution"
          action={
            <Button size="sm" onClick={() => setStarError(null)}>
              OK
            </Button>
          }
        >
          {starError}
        </Notice>
      )}
      {recent.length > 0 && (
        <Row title="Recently opened" docs={recent} tile={(doc) => tile(doc, "row")} />
      )}
      {browsing && starred.length > 0 && (
        <Row
          title="Favorites"
          docs={starred.slice(0, 12)}
          tile={(doc) => tile(doc, "row")}
          onAll={() => setShelf("favorites")}
        />
      )}
      <section className="flex flex-col gap-3" aria-label="Documents">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-title font-semibold text-ink-1">
            {shelf === "favorites" ? "Favorites" : shelf === "phone" ? "On this phone" : "All documents"}
            <span className="ml-2 text-caption font-normal tabular-nums text-ink-3">{shown.length}</span>
          </h2>
          <label className="sr-only" htmlFor="lum-phone-sort">
            Sort by
          </label>
          <select
            id="lum-phone-sort"
            value={prefs.sort}
            onChange={(e) => setPrefs((p) => ({ ...p, sort: e.target.value as Sort }))}
            className="h-9 rounded-md border border-hairline bg-raised px-2 text-ui text-ink-1"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <IconButton
            label={prefs.layout === "grid" ? "Show as a list" : "Show as covers"}
            {...TOUCH}
            onClick={() => setPrefs((p) => ({ ...p, layout: p.layout === "grid" ? "list" : "grid" }))}
          >
            {prefs.layout === "grid" ? <List /> : <LayoutGrid />}
          </IconButton>
        </div>
        {shown.length === 0 && (
          <p className="text-ui text-ink-2">
            {query.trim()
              ? "No document matches."
              : shelf === "favorites"
                ? "No favorites yet. Tap the star on a document, here or on your computer."
                : "Nothing saved yet. A document you open is kept here to read offline."}
          </p>
        )}
        {prefs.layout === "grid" ? (
          <ul className="grid grid-cols-2 gap-x-4 gap-y-5 min-[480px]:grid-cols-3">
            {drawn.map((doc) => (
              <li key={doc.id}>{tile(doc, "grid")}</li>
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col divide-y divide-hairline border-y border-hairline">
            {drawn.map((doc) => (
              <li key={doc.id}>{tile(doc, "list")}</li>
            ))}
          </ul>
        )}
        {drawn.length < shown.length && <MoreWhenNear onNear={() => setDrawnTo({ view: viewKey, count: limit + PAGE })} />}
      </section>
    </div>
  )
}

/** While a shelf or search narrows the library, Android's back returns to all of it. */
function BackToAll({ onBack }: { onBack: () => void }) {
  useBack(onBack)
  return null
}

/** Calls onNear as it scrolls into view, to draw the next page of tiles. */
function MoreWhenNear({ onNear }: { onNear: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(onNear)
  useEffect(() => {
    latest.current = onNear
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) latest.current()
    }, { rootMargin: "600px" })
    seen.observe(el)
    return () => seen.disconnect()
  }, [])
  return <div ref={ref} className="h-px" aria-hidden />
}

function Row({
  title,
  docs,
  tile,
  onAll,
}: {
  title: string
  docs: CachedDocument[]
  tile: (doc: CachedDocument) => React.ReactNode
  onAll?: () => void
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="flex items-center justify-between">
        <h2 className="text-title font-semibold text-ink-1">{title}</h2>
        {onAll && (
          <Button variant="ghost" size="sm" onClick={onAll}>
            See all
          </Button>
        )}
      </div>
      <ul className="-mx-6 flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-6 px-6 pb-1">
        {docs.map((doc) => (
          <li key={doc.id} className="w-28 shrink-0 snap-start">
            {tile(doc)}
          </li>
        ))}
      </ul>
    </section>
  )
}

function DocumentTile({
  doc,
  size,
  cover,
  favorite,
  saved,
  importing,
  disabled,
  onOpen,
  onStar,
}: {
  doc: CachedDocument
  size: "row" | "grid" | "list"
  /** A URL, null when the server has none, undefined until it is known. */
  cover: string | null | undefined
  favorite: boolean
  saved: boolean
  importing: boolean
  disabled: boolean
  onOpen: () => void
  onStar: () => void
}) {
  const kind = (doc.kind in KIND_LABELS ? doc.kind : "notes") as DocumentKind
  const status = importing ? "Importing" : saved ? "On this phone" : null
  const line = tileLine(doc, KIND_LABELS[kind])
  // A 44pt target; over a cover, the circle drawn inside it is smaller.
  const starButton = (
    <IconButton
      label={favorite ? `Remove ${humanizeTitle(doc.title)} from favorites` : `Add ${humanizeTitle(doc.title)} to favorites`}
      aria-pressed={favorite}
      {...TOUCH}
      onClick={onStar}
      className={cn(TOUCH.className, "hover:bg-transparent", favorite ? "text-caution" : "text-ink-3")}
    >
      <span className={cn("flex size-8 items-center justify-center rounded-full", size !== "list" && "bg-raised/85 backdrop-blur-sm")}>
        <Star className={cn(favorite && "fill-current")} />
      </span>
    </IconButton>
  )

  if (size === "list") {
    return (
      <div className="flex items-center gap-3 py-2">
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={onOpen}
          className="h-auto min-w-0 flex-1 justify-start gap-3 whitespace-normal rounded-none px-0 py-1 text-left"
        >
          <Cover doc={doc} kind={kind} url={cover} className="w-12 shrink-0" small />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="line-clamp-2 break-words text-body font-semibold text-ink-1">{humanizeTitle(doc.title)}</span>
            <span className="text-caption text-ink-3">
              {line}
              {status && ` · ${status}`}
            </span>
          </span>
        </Button>
        {starButton}
      </div>
    )
  }

  return (
    <div className="relative">
      <Button
        variant="ghost"
        disabled={disabled}
        onClick={onOpen}
        className="h-auto w-full flex-col items-stretch gap-1.5 whitespace-normal rounded-md p-0 text-left hover:bg-transparent"
      >
        <Cover doc={doc} kind={kind} url={cover} small={size === "row"} />
        <span className={cn("line-clamp-2 break-words font-semibold text-ink-1", size === "row" ? "text-caption" : "text-ui")}>
          {humanizeTitle(doc.title)}
        </span>
        {size === "grid" && (
          <span className="truncate text-caption font-normal text-ink-3">{status ?? line}</span>
        )}
      </Button>
      {/* Over the cover's corner, outside the open button: a control in a control is unreachable.
          A row is for getting back to a document quickly; its star is in the grid and the list. */}
      {size === "grid" && <div className="absolute right-0 top-0">{starButton}</div>}
    </div>
  )
}

/** The server's cover, or one drawn from the kind and title, as the desktop library does. */
function Cover({
  doc,
  kind,
  url,
  small = false,
  className,
}: {
  doc: CachedDocument
  kind: DocumentKind
  url: string | null | undefined
  small?: boolean
  className?: string
}) {
  const [broken, setBroken] = useState(false)
  const tone = KIND_TONE[kind]
  const Icon = KIND_ICONS[kind] || Sparkles
  return (
    <span
      className={cn(
        "relative block aspect-[3/4] w-full overflow-hidden rounded-md border border-hairline bg-sunken",
        className,
      )}
    >
      {url && !broken ? (
        <img src={url} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} />
      ) : (
        <span className="absolute inset-0 flex flex-col justify-between p-2">
          <span className={cn("block h-1 w-6 rounded-full", tone.fill)} />
          {!small && (
            <span className="line-clamp-4 text-caption font-semibold leading-snug text-ink-1">{humanizeTitle(doc.title)}</span>
          )}
          <span className="text-eyebrow font-semibold uppercase text-ink-3">{doc.format}</span>
          <Icon aria-hidden className={cn("absolute -bottom-2 -right-2 size-14 opacity-15", tone.text)} />
        </span>
      )}
    </span>
  )
}
