// VizCanvas -- the right-hand pane that holds the Sigma canvas and
// every overlay that lives above it: state overlays (no-doc-selected,
// KG loading/error/empty), the optional <TagGraph> in tags mode,
// the interaction hint banner, camera controls, legend, note preview
// panel, node click popover, and edge hover tooltip.
//
// Sigma instance lifecycle is owned by the useSigma hook (called by
// the parent so it can reuse the camera handlers + canvasRef).
// Selection state (selectedNode, edgeTooltip) is also parent-owned so
// VizSidebar can consume selectedNoteId.

import type Graph from "graphology"
import { Network } from "lucide-react"
import type { Ref } from "react"

import NotePreviewPanel from "@/components/NotePreviewPanel"
import TagGraph from "@/components/TagGraph"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import type { GraphEmptyReason } from "@/lib/vizUtils"

import { CameraControls } from "./CameraControls"
import { CanvasOverlays } from "./CanvasOverlays"
import { GraphLegend } from "./GraphLegend"
import { NodePopover } from "./NodePopover"
import type { SelectedNodeInfo, TagGraphData } from "./types"

interface VizCanvasProps {
  // Sigma host
  canvasRef: Ref<HTMLDivElement>
  filteredGraph: Graph | null
  viewMode: string
  // Tag graph
  tagGraphData: TagGraphData | undefined
  tagGraphLoading: boolean
  tagGraphError: boolean
  onTagGraphRetry: () => void
  // No-doc-selected state
  noDocSelected: boolean
  onShowAll: () => void
  // Overlay states
  kgIsLoading: boolean
  kgIsError: boolean
  showEmpty: boolean
  emptyReason: GraphEmptyReason
  emptyScope: "document" | "all"
  showAllHidden: boolean
  entityNodeCount: number
  onKgRetry: () => void
  // Camera + legend
  zoomIn: () => void
  zoomOut: () => void
  resetCamera: () => void
  showRetention: boolean
  graphStats: { typeCounts: Map<string, number> } | null
  // Selection
  selectedNoteId: string | null
  onCloseNotePreview: () => void
  selectedNode: SelectedNodeInfo | null
  onCloseNode: () => void
  activeDocumentId: string | null
  onNavigate: (path: string) => void
  edgeTooltip: string | null
}

export function VizCanvas(props: VizCanvasProps) {
  const {
    canvasRef,
    filteredGraph,
    viewMode,
    tagGraphData,
    tagGraphLoading,
    tagGraphError,
    onTagGraphRetry,
    noDocSelected,
    onShowAll,
    kgIsLoading,
    kgIsError,
    showEmpty,
    emptyReason,
    emptyScope,
    showAllHidden,
    entityNodeCount,
    onKgRetry,
    zoomIn,
    zoomOut,
    resetCamera,
    showRetention,
    graphStats,
    selectedNoteId,
    onCloseNotePreview,
    selectedNode,
    onCloseNode,
    activeDocumentId,
    onNavigate,
    edgeTooltip,
  } = props

  const hasGraph = Boolean(filteredGraph && filteredGraph.order > 0)

  return (
    <div className="flex-1 relative" style={{ minWidth: 0 }}>
      {/* No-document-selected state */}
      {noDocSelected && viewMode !== "tags" && (
        <div className="absolute inset-0 flex items-center justify-center p-6">
          <EmptyState
            icon={Network}
            title="No document selected"
            hint="Pick a document from the library list, or explore the whole library."
            action={<Button variant="primary" onClick={onShowAll}>Show all documents</Button>}
          />
        </div>
      )}

      {/* Knowledge graph state overlays */}
      <CanvasOverlays
        kgShowLoading={!noDocSelected && kgIsLoading && viewMode !== "tags"}
        kgShowError={!noDocSelected && !kgIsLoading && kgIsError && viewMode !== "tags"}
        showEmpty={showEmpty}
        emptyReason={emptyReason}
        emptyScope={emptyScope}
        showAllHidden={showAllHidden}
        entityNodeCount={entityNodeCount}
        onKgRetry={onKgRetry}
      />

      {/* Tag co-occurrence graph */}
      {viewMode === "tags" && (
        <div className="absolute inset-0">
          <TagGraph
            nodes={tagGraphData?.nodes ?? []}
            edges={tagGraphData?.edges ?? []}
            isLoading={tagGraphLoading}
            isError={tagGraphError}
            onRetry={onTagGraphRetry}
          />
        </div>
      )}

      {/* Sigma canvas */}
      <div
        ref={canvasRef}
        style={{
          width: "100%",
          height: "100%",
          display: viewMode === "tags" ? "none" : "block",
        }}
      />

      {/* Mouse and wheel instructions; a phone has neither. */}
      {hasGraph && (
        <div
          className="pointer-events-none absolute left-1/2 top-3 z-10 hidden -translate-x-1/2 animate-pulse sm:block"
          style={{ animationIterationCount: 3, animationDuration: "1.5s" }}
        >
          <div className="rounded-full border border-hairline bg-raised/95 px-3 py-1 text-caption text-ink-2 shadow-sm backdrop-blur-sm">
            Scroll to zoom · Click a node to explore · Drag to pan
          </div>
        </div>
      )}

      <CameraControls
        visible={hasGraph || viewMode === "tags"}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onReset={resetCamera}
      />

      <GraphLegend
        showRetention={showRetention}
        hasGraph={hasGraph}
        typeCounts={graphStats?.typeCounts ?? null}
      />

      {/* Note node preview panel */}
      {selectedNoteId && (
        <NotePreviewPanel noteId={selectedNoteId} onClose={onCloseNotePreview} />
      )}

      {/* Node click popover */}
      {selectedNode && (
        <NodePopover
          node={selectedNode}
          activeDocumentId={activeDocumentId}
          onClose={onCloseNode}
          onNavigate={onNavigate}
        />
      )}

      {/* Edge hover tooltip */}
      {edgeTooltip && (
        <div className="absolute bottom-4 right-16 z-10 rounded-md border border-hairline bg-raised px-2.5 py-1 text-caption text-ink-1 shadow-sm">
          {edgeTooltip.replace(/_/g, " ")}
        </div>
      )}
    </div>
  )
}
