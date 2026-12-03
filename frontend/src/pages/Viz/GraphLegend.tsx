// Bottom-left legend on the Viz canvas. Two modes:
//   - retention overlay enabled: the mastery bands plus blind spots
//   - otherwise: top-8 entity types from graphStats.typeCounts
// Hidden when there is no graph to legend for.

import { BLIND_SPOT_COLOR, DEFAULT_COLOR, TYPE_COLORS } from "./constants"
import { MASTERY_BANDS } from "./utils"
import type { EntityType } from "@/lib/vizUtils"

interface GraphLegendProps {
  showRetention: boolean
  hasGraph: boolean
  typeCounts: Map<string, number> | null
}

const PANEL = "absolute bottom-4 left-4 z-10 rounded-lg border border-hairline bg-raised/95 px-3 py-2.5 shadow-sm backdrop-blur-sm max-sm:bottom-3 max-sm:left-3"

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <div className="flex items-center gap-1">
      <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full" style={{ backgroundColor: color }} />
      <span className="text-caption text-ink-2">{label}</span>
    </div>
  )
}

export function GraphLegend({ showRetention, hasGraph, typeCounts }: GraphLegendProps) {
  if (showRetention && hasGraph) {
    return (
      <div className={`${PANEL} max-w-60`}>
        <p className="lum-eyebrow mb-2">Retention strength</p>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {[...MASTERY_BANDS].reverse().map((b) => (
            <Swatch key={b.label} color={b.color} label={b.label} />
          ))}
          <Swatch color={BLIND_SPOT_COLOR} label="No flashcards" />
        </div>
      </div>
    )
  }

  if (!typeCounts || typeCounts.size === 0) return null

  return (
    <div className={`${PANEL} max-w-52`}>
      <p className="lum-eyebrow mb-2">Legend</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {Array.from(typeCounts.entries())
          .filter(([t]) => t !== "cluster" && t !== "note")
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([type, count], i) => (
            // A phone shows the four largest types, so the legend never covers half the graph.
            <span key={type} className={i >= 4 ? "max-sm:hidden" : undefined}>
              <Swatch
                color={TYPE_COLORS[type as EntityType] ?? DEFAULT_COLOR}
                label={`${type.toLowerCase().replace(/_/g, " ")} (${count})`}
              />
            </span>
          ))}
      </div>
    </div>
  )
}
