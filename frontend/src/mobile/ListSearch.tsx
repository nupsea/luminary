import { Search } from "lucide-react"

import { Input } from "@/components/ui/input"

// Below this a list fits on a screen or two, and a search box is only in the way.
const SEARCH_FROM = 8

/** A list's search box, once the list is long enough to need one. */
export function ListSearch({
  count,
  label,
  value,
  onChange,
}: {
  count: number
  label: string
  value: string
  onChange: (value: string) => void
}) {
  if (count <= SEARCH_FROM) return null
  return (
    <label className="relative">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 pl-9"
      />
    </label>
  )
}
