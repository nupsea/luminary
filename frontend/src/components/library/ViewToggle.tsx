import { LayoutGrid, List } from "lucide-react"
import { SegmentedControl } from "@/components/ui/segmented-control"
import type { ViewMode } from "./types"

interface ViewToggleProps {
  value: ViewMode
  onChange: (value: ViewMode) => void
}

const OPTIONS = [
  { value: "grid" as const, label: <><LayoutGrid aria-hidden /><span className="sr-only">Grid</span></>, tip: "Grid view" },
  { value: "list" as const, label: <><List aria-hidden /><span className="sr-only">List</span></>, tip: "List view" },
]

export function ViewToggle({ value, onChange }: ViewToggleProps) {
  return <SegmentedControl label="View" value={value} options={OPTIONS} onChange={onChange} className="[&_[role=radio]]:px-2" />
}
