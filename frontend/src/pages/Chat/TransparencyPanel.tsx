// Per-message transparency panel: confidence badge + collapsible "How I Answered" details.

import { Info } from "lucide-react"
import { useState } from "react"

import { Badge } from "@/components/ui/badge"
import { IconButton } from "@/components/ui/button"
import { TRANSPARENCY_DEFAULT_OPEN } from "@/lib/chatSettingsUtils"

import { STRATEGY_LABEL, SUMMARY_SOURCE, TRANSPARENCY_BADGE } from "./constants"
import type { TransparencyInfo } from "./types"

export function TransparencyPanel({ transparency }: { transparency: TransparencyInfo }) {
  const [open, setOpen] = useState(TRANSPARENCY_DEFAULT_OPEN)
  const summarySource = SUMMARY_SOURCE[transparency.strategy_used]

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-1">
        {transparency.confidence_level !== "unknown" && (
          <Badge variant={TRANSPARENCY_BADGE[transparency.confidence_level] ?? TRANSPARENCY_BADGE.low} className="capitalize">
            {transparency.confidence_level} confidence
          </Badge>
        )}
        {summarySource && <Badge variant="neutral">{summarySource}</Badge>}
        <IconButton
          label={open ? "Hide retrieval details" : "How I answered"}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="h-6 w-6 [&_svg]:size-3.5"
        >
          <Info />
        </IconButton>
      </div>
      {open && (
        <div className="mt-2 space-y-1 rounded-md border border-hairline bg-sunken px-3 py-2 text-caption text-ink-2">
          <div>
            <span className="font-medium text-ink-1">Strategy:</span>{" "}
            {STRATEGY_LABEL[transparency.strategy_used] ?? transparency.strategy_used}
          </div>
          {!summarySource && (
            <div>
              <span className="font-medium text-ink-1">Sources:</span>{" "}
              {transparency.chunk_count} chunk{transparency.chunk_count !== 1 ? "s" : ""}
              {transparency.section_count > 0
                ? ` from ${transparency.section_count} section${transparency.section_count !== 1 ? "s" : ""}`
                : ""}
            </div>
          )}
          {transparency.augmented && (
            <div className="italic">Context was extended after initial low confidence</div>
          )}
        </div>
      )}
    </div>
  )
}
