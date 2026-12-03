import {
  Book,
  BookOpen,
  Cpu,
  FileCode,
  FileText,
  MessageSquare,
  Mic,
  Star,
  StickyNote,
  Video,
  type LucideIcon,
} from "lucide-react"
import { Chip } from "@/components/ui/chip"
import { cn } from "@/lib/utils"
import {
  toggleChip as toggleChipTypes,
  visibleChips,
  type LibraryFacets,
  type TypeChip as TypeChipBase,
} from "./filterChips"
import type { DocumentKind } from "./types"

export type { LibraryFacets }

/** A chip for one document kind, the vocabulary the card badge shows (#223). */
interface TypeChip extends TypeChipBase {
  icon: LucideIcon
}

const TYPE_GROUPS: { label: string; items: TypeChip[] }[] = [
  {
    label: "Library",
    items: [
      { id: "book", label: "Books", icon: Book },
      { id: "technical", label: "Technical", icon: Cpu },
      { id: "paper", label: "Papers", icon: FileText },
      { id: "code", label: "Code", icon: FileCode },
    ],
  },
  {
    label: "Capture",
    items: [
      { id: "conversation", label: "Conversations", icon: MessageSquare },
      { id: "notes", label: "Notes", icon: StickyNote },
    ],
  },
  {
    label: "Media",
    items: [
      { id: "audio", label: "Audio", icon: Mic },
      { id: "video", label: "Video", icon: Video },
    ],
  },
]

// Formats worth naming. A format answers a different question from a type --
// "which file is this" rather than "what kind of thing" -- which is why E-Books
// belongs here and never worked as a content type.
const FORMAT_LABELS: Record<string, { label: string; icon: LucideIcon }> = {
  epub: { label: "E-Books", icon: BookOpen },
  pdf: { label: "PDF", icon: FileText },
  md: { label: "Markdown", icon: FileCode },
  txt: { label: "Text", icon: FileText },
  docx: { label: "Word", icon: FileText },
}

interface FilterBarProps {
  selected: Set<DocumentKind>
  onChange: (selected: Set<DocumentKind>) => void
  selectedFormats: Set<string>
  onFormatsChange: (selected: Set<string>) => void
  favoriteOnly?: boolean
  onFavoriteToggle?: () => void
  /** Counts over the whole library. Undefined while loading: chips stay hidden
   *  rather than flashing in and out as the numbers arrive. */
  facets?: LibraryFacets
}

function FilterGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col gap-2">
      <span className="lum-eyebrow">{label}</span>
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  )
}

export function FilterBar({
  selected,
  onChange,
  selectedFormats,
  onFormatsChange,
  favoriteOnly,
  onFavoriteToggle,
  facets,
}: FilterBarProps) {
  function toggleChip(chip: TypeChip) {
    onChange(toggleChipTypes(chip, selected))
  }

  function toggleFormat(format: string) {
    const next = new Set(selectedFormats)
    if (next.has(format)) next.delete(format)
    else next.add(format)
    onFormatsChange(next)
  }

  const groups = TYPE_GROUPS.map((group) => ({
    label: group.label,
    items: visibleChips(group.items, facets) as { chip: TypeChip; count: number }[],
  })).filter((group) => group.items.length > 0)

  const formats = Object.entries(facets?.formats ?? {})
    .filter(([id, count]) => count > 0 && id in FORMAT_LABELS)
    .sort((a, b) => b[1] - a[1])

  if (groups.length === 0 && formats.length === 0 && !onFavoriteToggle) return null

  return (
    <div className="no-scrollbar flex w-full items-start gap-8 overflow-x-auto pb-1">
      {onFavoriteToggle && (
        <FilterGroup label="Quick filter">
          <Chip selected={!!favoriteOnly} count={facets?.favorite_count} onClick={onFavoriteToggle}>
            <Star aria-hidden className={cn(favoriteOnly && "fill-current")} />
            Favorites
          </Chip>
        </FilterGroup>
      )}
      {groups.map((group) => (
        <FilterGroup key={group.label} label={group.label}>
          {group.items.map(({ chip, count }) => (
            <Chip key={chip.id} selected={selected.has(chip.id)} count={count} onClick={() => toggleChip(chip)}>
              <chip.icon aria-hidden />
              {chip.label}
            </Chip>
          ))}
        </FilterGroup>
      ))}
      {formats.length > 0 && (
        <FilterGroup label="Format">
          {formats.map(([id, count]) => {
            const { label, icon: Icon } = FORMAT_LABELS[id]
            return (
              <Chip key={id} selected={selectedFormats.has(id)} count={count} onClick={() => toggleFormat(id)}>
                <Icon aria-hidden />
                {label}
              </Chip>
            )
          })}
        </FilterGroup>
      )}
    </div>
  )
}
