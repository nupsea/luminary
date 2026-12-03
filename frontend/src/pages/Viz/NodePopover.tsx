// Floating popover that appears next to a clicked node. Shows the
// label + type pill, the mention count,
// the source-diagram thumbnail when applicable, and a
// "Find in document" jump.

import { X } from "lucide-react"

import { Button, IconButton } from "@/components/ui/button"
import { apiUrl } from "@/lib/apiClient"
import type { EntityType } from "@/lib/vizUtils"

import { DEFAULT_COLOR, TYPE_COLORS } from "./constants"
import type { SelectedNodeInfo } from "./types"
import { getNodeFindInDocUrl } from "./utils"

interface NodePopoverProps {
  node: SelectedNodeInfo
  activeDocumentId: string | null
  onClose: () => void
  onNavigate: (path: string) => void
}

export function NodePopover({
  node,
  activeDocumentId,
  onClose,
  onNavigate,
}: NodePopoverProps) {
  return (
    // Below `sm` a popover beside the node would run off the screen, so it docks above the controls.
    <div
      role="dialog"
      aria-label={node.label}
      className="fixed z-50 min-w-52 max-w-72 rounded-lg border border-hairline bg-raised p-4 shadow-overlay max-sm:!left-3 max-sm:!right-3 max-sm:!top-auto max-sm:bottom-24 max-sm:max-w-none"
      style={{ left: node.screenX + 12, top: node.screenY - 70 }}
    >
      <IconButton label="Close" tooltip={false} onClick={onClose} className="absolute right-1.5 top-1.5 h-7 w-7 [&_svg]:size-3.5">
        <X />
      </IconButton>
      <div className="mb-2 flex items-center gap-2 pr-6">
        <span
          aria-hidden
          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: TYPE_COLORS[node.type as EntityType] ?? DEFAULT_COLOR }}
        />
        <span className="lum-eyebrow">{node.type.replace(/_/g, " ")}</span>
      </div>
      <p className="mb-1 text-title font-semibold text-ink-1">{node.label}</p>
      <p className="mb-3 text-caption text-ink-2">
        {node.frequency} {node.frequency === 1 ? "mention" : "mentions"}
      </p>
      {node.source_image_id && (
        <div className="mb-3">
          <img
            src={apiUrl(`/images/${node.source_image_id}/raw`)}
            alt="Source diagram"
            className="max-h-40 w-full rounded-md border border-hairline object-contain"
            onError={(e) => {
              ;(e.target as HTMLImageElement).style.display = "none"
            }}
          />
        </div>
      )}
      <Button
        className="w-full"
        onClick={() => {
          const url = getNodeFindInDocUrl(node, activeDocumentId)
          onClose()
          onNavigate(url)
        }}
      >
        Find in document
      </Button>
    </div>
  )
}
