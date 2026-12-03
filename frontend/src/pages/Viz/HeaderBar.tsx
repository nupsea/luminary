// Top header bar of the Viz page: title + view-mode switch + scope
// switch + node/edge counts. Pure presentation -- the parent
// owns the state and passes the values + callbacks in.

import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { SegmentedControl } from "@/components/ui/segmented-control"
import { StatPill } from "@/components/ui/stat-pill"

interface ViewModeOption {
  key: string
  label: string
  icon: LucideIcon
}

interface HeaderBarProps {
  viewModes: ViewModeOption[]
  viewMode: string
  onSelectViewMode: (key: string) => void
  scope: "document" | "all"
  onSelectScope: (scope: "document" | "all") => void
  graphStats: { nodeCount: number; edgeCount: number } | null
  backButton?: ReactNode
  /** Opens the sidebar's filters in a sheet below `sm`. */
  filtersButton?: ReactNode
}

export function HeaderBar({
  viewModes,
  viewMode,
  onSelectViewMode,
  scope,
  onSelectScope,
  graphStats,
  backButton,
  filtersButton,
}: HeaderBarProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline bg-canvas px-3 py-2 sm:gap-4 sm:px-6">
      {backButton}
      <h1 className="text-h3 font-semibold text-ink-1 max-sm:sr-only">Map</h1>

      {/* Below `sm` the views keep their icons; the names are for screen readers. */}
      <SegmentedControl
        label="Map view"
        value={viewMode}
        onChange={onSelectViewMode}
        options={viewModes.map(({ key, label, icon: Icon }) => ({
          value: key,
          label: (
            <>
              <Icon />
              <span className="max-sm:sr-only">{label}</span>
            </>
          ),
        }))}
      />

      {viewMode !== "tags" && (
        <SegmentedControl
          label="Graph scope"
          value={scope}
          onChange={onSelectScope}
          options={[
            { value: "document", label: "This doc" },
            { value: "all", label: "All docs" },
          ]}
        />
      )}

      <div className="ml-auto flex items-center gap-2">
        {graphStats && (
          <span className="hidden items-center gap-1.5 md:flex">
            <StatPill value={graphStats.nodeCount} label="nodes" />
            <StatPill value={graphStats.edgeCount} label="edges" />
          </span>
        )}
        {filtersButton}
      </div>
    </div>
  )
}
