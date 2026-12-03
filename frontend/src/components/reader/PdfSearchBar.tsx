import { useEffect, useRef } from "react"
import { ChevronUp, ChevronDown, X, Search } from "lucide-react"

import { IconButton } from "@/components/ui/button"

interface PdfSearchBarProps {
  query: string
  onQueryChange: (q: string) => void
  matchLabel: string
  onNext: () => void
  onPrev: () => void
  onClose: () => void
}

const BAR_ICON = "size-6"

export function PdfSearchBar({
  query,
  onQueryChange,
  matchLabel,
  onNext,
  onPrev,
  onClose,
}: PdfSearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  return (
    <div className="absolute right-2 top-2 z-50 flex items-center gap-1 rounded-lg border border-hairline bg-raised px-2 py-1 shadow-overlay">
      <Search aria-hidden className="size-3.5 shrink-0 text-ink-3" />
      <input
        ref={inputRef}
        type="text"
        className="w-44 bg-transparent px-1 text-ui text-ink-1 outline-none placeholder:text-ink-3"
        placeholder="Find in document..."
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            if (e.shiftKey) onPrev()
            else onNext()
          }
          if (e.key === "Escape") onClose()
        }}
        aria-label="Search in PDF"
      />
      {query && (
        <span role="status" className="whitespace-nowrap text-caption text-ink-2">{matchLabel}</span>
      )}
      <IconButton label="Previous match (Shift+Enter)" onClick={onPrev} disabled={!query} className={BAR_ICON}>
        <ChevronUp />
      </IconButton>
      <IconButton label="Next match (Enter)" onClick={onNext} disabled={!query} className={BAR_ICON}>
        <ChevronDown />
      </IconButton>
      <IconButton label="Close search (Escape)" onClick={onClose} className={BAR_ICON}>
        <X />
      </IconButton>
    </div>
  )
}
