// StudyBrowser -- the header picker for the Study page. Replaces the
// documents-only dropdown with one popover that browses BOTH collections and
// standalone documents in two clearly separated, labelled sections, so you can
// jump to either from any state (a doc being open no longer traps you).

import { useEffect, useMemo, useRef, useState } from "react"
import {
  BookOpen,
  Check,
  ChevronDown,
  CornerDownRight,
  Home,
  Layers,
  Search,
  StickyNote,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { cn } from "@/lib/utils"

import type { DocListItem } from "./types"

export interface CollectionNode {
  id: string
  name: string
  color?: string
  document_count?: number
  note_count?: number
  children?: CollectionNode[]
}

interface StudyBrowserProps {
  docs: DocListItem[]
  collections: CollectionNode[]
  activeDocId: string | null
  activeCollectionId: string | null
  onSelectDoc: (id: string) => void
  onSelectCollection: (id: string) => void
  onClear: () => void
}

interface FlatCollection extends CollectionNode {
  _depth: number
  _parentName: string | null
}

function flattenCollections(
  items: CollectionNode[],
  depth = 0,
  parentName: string | null = null,
): FlatCollection[] {
  const out: FlatCollection[] = []
  for (const item of items) {
    out.push({ ...item, _depth: depth, _parentName: parentName })
    if (item.children?.length) {
      out.push(...flattenCollections(item.children, depth + 1, item.name))
    }
  }
  return out
}

export function StudyBrowser({
  docs,
  collections,
  activeDocId,
  activeCollectionId,
  onSelectDoc,
  onSelectCollection,
  onClear,
}: StudyBrowserProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const containerRef = useRef<HTMLDivElement>(null)

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  const flatCollections = useMemo(() => flattenCollections(collections), [collections])

  const q = query.trim().toLowerCase()
  const filteredCollections = q
    ? flatCollections.filter((c) => c.name.toLowerCase().includes(q))
    : flatCollections
  const filteredDocs = q
    ? docs.filter((d) => d.title.toLowerCase().includes(q))
    : docs

  const activeCollection = flatCollections.find((c) => c.id === activeCollectionId)
  const activeDoc = docs.find((d) => d.id === activeDocId)

  // Trigger label + icon reflect what's currently selected.
  const TriggerIcon = activeCollection ? Layers : activeDoc ? BookOpen : Search
  const triggerLabel =
    activeCollection?.name ?? activeDoc?.title ?? "Browse collections & documents"

  const choose = (fn: () => void) => {
    fn()
    setOpen(false)
    setQuery("")
  }

  return (
    <div ref={containerRef} className="relative">
      <Button
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="min-w-60 max-w-sm rounded-full max-sm:min-w-0 max-sm:max-w-full"
      >
        <TriggerIcon className="text-ink-2" />
        <span className="truncate">{triggerLabel}</span>
        <ChevronDown className={cn("ml-auto text-ink-2 transition-transform", open && "rotate-180")} />
      </Button>

      {open && (
        <div className="absolute left-0 top-11 z-50 w-[380px] overflow-hidden max-sm:fixed max-sm:inset-x-4 max-sm:top-16 max-sm:w-auto rounded-xl border border-hairline bg-raised shadow-overlay">
          <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
            <Search size={14} className="text-ink-2" />
            <input
              autoFocus
              aria-label="Search collections and documents"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search collections and documents..."
              className="flex-1 bg-transparent text-body text-ink-1 outline-none placeholder:text-ink-3"
            />
          </div>

          <div className="max-h-[420px] overflow-y-auto py-1">
            <MenuRow onClick={() => choose(onClear)} selected={!activeCollectionId && !activeDocId}>
              <Home className="text-ink-2" />
              <span>Study home</span>
            </MenuRow>

            <SectionLabel icon={Layers} label="Collections" count={filteredCollections.length} />
            {filteredCollections.length === 0 ? (
              <EmptyRow text={q ? "No matching collections" : "No collections yet"} />
            ) : (
              filteredCollections.map((c) => (
                <MenuRow
                  key={c.id}
                  onClick={() => choose(() => onSelectCollection(c.id))}
                  selected={c.id === activeCollectionId}
                  style={{ paddingLeft: 12 + c._depth * 16 }}
                  meta={
                    <>
                      {(c.document_count ?? 0) > 0 && (
                        <span className="flex items-center gap-0.5">
                          <BookOpen size={11} />
                          {c.document_count}
                        </span>
                      )}
                      {(c.note_count ?? 0) > 0 && (
                        <span className="flex items-center gap-0.5">
                          <StickyNote size={11} />
                          {c.note_count}
                        </span>
                      )}
                    </>
                  }
                >
                  {c._depth > 0 && <CornerDownRight className="text-ink-3" />}
                  <Layers className="text-ink-2" />
                  <span className="truncate">{c.name}</span>
                </MenuRow>
              ))
            )}

            <SectionLabel icon={BookOpen} label="Documents" count={filteredDocs.length} />
            {filteredDocs.length === 0 ? (
              <EmptyRow text={q ? "No matching documents" : "No documents yet"} />
            ) : (
              filteredDocs.map((d) => (
                <MenuRow key={d.id} onClick={() => choose(() => onSelectDoc(d.id))} selected={d.id === activeDocId}>
                  <BookOpen className="text-ink-2" />
                  <span className="truncate">{humanizeTitle(d.title)}</span>
                </MenuRow>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}

interface MenuRowProps extends React.ComponentProps<typeof Button> {
  selected: boolean
  meta?: React.ReactNode
}

function MenuRow({ selected, meta, children, className, ...props }: MenuRowProps) {
  return (
    <Button
      variant="ghost"
      aria-current={selected || undefined}
      className={cn(
        "h-auto w-full justify-start gap-2.5 rounded-none px-3 py-2 text-left text-body font-normal text-ink-1",
        selected && "bg-hover",
        className,
      )}
      {...props}
    >
      {children}
      <span className="ml-auto flex shrink-0 items-center gap-2 text-caption text-ink-2">
        {meta}
        {selected && <Check className="text-ink-1" />}
      </span>
    </Button>
  )
}

function SectionLabel({
  icon: Icon,
  label,
  count,
}: {
  icon: typeof Layers
  label: string
  count: number
}) {
  return (
    <div className="lum-eyebrow mt-1 flex items-center gap-1.5 px-3 pb-1 pt-2">
      <Icon size={11} />
      {label}
      <span>({count})</span>
    </div>
  )
}

function EmptyRow({ text }: { text: string }) {
  return <div className="px-3 py-2 text-caption italic text-ink-2">{text}</div>
}
