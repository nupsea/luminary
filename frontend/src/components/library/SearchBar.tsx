import { Search } from "lucide-react"

interface SearchBarProps {
  value: string
  onChange: (value: string) => void
}

export function SearchBar({ value, onChange }: SearchBarProps) {
  return (
    <div className="relative w-full sm:w-auto sm:flex-1">
      <Search size={16} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
      <input
        type="text"
        placeholder="Search documents..."
        aria-label="Search documents"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-md border border-hairline bg-raised pl-9 pr-3 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
      />
    </div>
  )
}
