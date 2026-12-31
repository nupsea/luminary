// Inline document-scope combobox shown in the Chat header.

import { BookOpen, ChevronDown, Globe, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { IconButton } from "@/components/ui/button"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { Skeleton } from "@/components/ui/skeleton"
import { buildScopeComboboxLabel } from "@/lib/chatSettingsUtils"

import type { DocListItem } from "./types"

interface DocumentScopeComboboxProps {
  docList: DocListItem[] | undefined
  selectedDocId: string | null
  onSelect: (docId: string | null) => void
}

export function DocumentScopeCombobox({ docList, selectedDocId, onSelect }: DocumentScopeComboboxProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClick)
    return () => document.removeEventListener("mousedown", handleClick)
  }, [open])

  const selectedTitle = docList?.find((d) => d.id === selectedDocId)?.title ?? null
  const label = buildScopeComboboxLabel(selectedTitle)

  const filtered = (docList ?? []).filter((d) =>
    d.title.toLowerCase().includes(search.toLowerCase()),
  )

  const scopeName = selectedTitle ?? "All documents"
  return (
    <div
      ref={containerRef}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) setOpen(false)
      }}
    >
      <div className="flex h-8 max-w-60 items-center rounded-md border border-hairline bg-raised text-ui text-ink-1 transition-colors hover:border-line-strong">
        <button
          type="button"
          onClick={() => { setOpen((prev) => !prev); setSearch("") }}
          aria-label={`Ask about: ${scopeName}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={scopeName}
          className="flex h-full min-w-0 items-center gap-1.5 rounded-md pl-2.5 pr-2"
        >
          {selectedDocId ? (
            <BookOpen size={13} className="shrink-0 text-ink-2" />
          ) : (
            <Globe size={13} className="shrink-0 text-ink-2" />
          )}
          <span className="truncate">{label}</span>
          {!selectedDocId && <ChevronDown size={12} className="shrink-0 text-ink-2" />}
        </button>
        {selectedDocId && (
          <IconButton
            label="Clear document selection"
            tooltip={false}
            onClick={() => onSelect(null)}
            className="mr-0.5 h-6 w-6 [&_svg]:size-3"
          >
            <X />
          </IconButton>
        )}
      </div>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-64 max-w-[calc(100vw-1.5rem)] rounded-md border border-hairline bg-raised shadow-overlay">
          <div className="border-b border-hairline px-2 py-1.5">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search documents..."
              aria-label="Search documents"
              className="w-full bg-transparent text-ui text-ink-1 outline-none placeholder:text-ink-2"
              autoFocus
            />
          </div>
          <div role="listbox" aria-label="Documents" className="max-h-48 overflow-auto py-1">
            {docList === undefined ? (
              <div className="px-3 py-2">
                <Skeleton className="h-4 w-full" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-2 text-ui text-ink-2">No documents yet</p>
            ) : (
              filtered.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  role="option"
                  aria-selected={doc.id === selectedDocId}
                  onClick={() => { onSelect(doc.id); setOpen(false) }}
                  className={`block w-full truncate px-3 py-1.5 text-left text-ui transition-colors hover:bg-hover ${doc.id === selectedDocId ? "bg-hover font-medium text-ink-1" : "text-ink-1"}`}
                >
                  {humanizeTitle(doc.title)}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
