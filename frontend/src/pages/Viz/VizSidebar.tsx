// Left-hand sidebar of the Viz page. Hidden when viewMode === "tags".
//
// Contains five sections:
//   1. Library context: doc filter + per-doc quick-select list
//   2. Notes in Context (when the notes layer is on)
//   3. Layers toggles (diagrams, prerequisites, cross-book, notes,
//      retention)
//   4. Needs Attention list (only when retention overlay is on)
//   5. Entity type filter + cluster view toggle
//
// All state lives in the parent (Viz.tsx); this component is a pure
// presentation surface that fires callbacks back. The props bag is
// large because the surface itself is large -- keep it that way
// rather than tunnelling state through context.

import type Graph from "graphology"
import { AlertTriangle, BookOpen, Eye, FileText, Filter, Library, Network, Search, StickyNote, X } from "lucide-react"

import { Button, IconButton } from "@/components/ui/button"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { Input } from "@/components/ui/input"
import type { ALL_ENTITY_TYPES } from "@/lib/vizUtils"
import { NOTE_NODE_COLOR } from "@/lib/noteGraphUtils"
import { cn } from "@/lib/utils"

import {
  BLIND_SPOT_COLOR,
  PREREQ_EDGE_COLOR,
  SAME_CONCEPT_COLOR,
  TYPE_COLORS,
} from "./constants"
import type { DocListItem, MasteryConceptsResponse } from "./types"
import { MASTERY_BANDS, masteryColor } from "./utils"

type EntityType = (typeof ALL_ENTITY_TYPES)[number]

interface VizSidebarProps {
  className?: string
  viewMode: string
  // Library
  docPickerSearch: string
  onDocPickerSearchChange: (v: string) => void
  onClearGlobalSearch: () => void
  /** Doc currently rendered on the canvas -- null while scope is "all". */
  selectedDocId: string | null
  onDocSelect: (docId: string | null) => void
  filteredDocList: DocListItem[]
  // Notes context
  showNotes: boolean
  filteredGraph: Graph | null
  selectedNoteId: string | null
  onSelectNoteId: (id: string | null) => void
  onClearSelectedNode: () => void
  // Layers
  showDiagramNodes: boolean
  setShowDiagramNodes: (fn: (v: boolean) => boolean) => void
  showPrerequisites: boolean
  setShowPrerequisites: (fn: (v: boolean) => boolean) => void
  showCrossBook: boolean
  setShowCrossBook: (fn: (v: boolean) => boolean) => void
  setShowNotes: (fn: (v: boolean) => boolean) => void
  showRetention: boolean
  setShowRetention: (fn: (v: boolean) => boolean) => void
  // Needs Attention
  masteryData: MasteryConceptsResponse | undefined
  onSetSearch: (v: string) => void
  // Entity types
  allEntityTypes: readonly EntityType[]
  activeTypes: Set<string>
  onToggleEntityType: (type: EntityType) => void
  onSelectAllEntityTypes: () => void
  onDeselectAllEntityTypes: () => void
  // Cluster
  clusterViewEnabled: boolean
  setClusterViewEnabled: (fn: (v: boolean) => boolean) => void
}

const SECTION = "border-b border-hairline px-4 py-3"
const ROW = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-caption transition-colors"
const ROW_ON = "bg-hover font-semibold text-ink-1"
const ROW_OFF = "text-ink-2 hover:bg-hover hover:text-ink-1"
const EMPTY = "px-2 py-3 text-center text-caption text-ink-2"

function SectionHeading({ icon: Icon, children }: { icon: typeof Eye; children: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <Icon size={13} aria-hidden className="text-ink-2" />
      <span className="lum-eyebrow">{children}</span>
    </div>
  )
}

function Dot({ color, on = true }: { color: string; on?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block h-2 w-2 shrink-0 rounded-full transition-opacity", on ? "opacity-100" : "opacity-30")}
      style={{ backgroundColor: color }}
    />
  )
}

export function VizSidebar(props: VizSidebarProps) {
  const {
    className,
    viewMode,
    docPickerSearch,
    onDocPickerSearchChange,
    onClearGlobalSearch,
    selectedDocId,
    onDocSelect,
    filteredDocList,
    showNotes,
    filteredGraph,
    selectedNoteId,
    onSelectNoteId,
    onClearSelectedNode,
    showDiagramNodes,
    setShowDiagramNodes,
    showPrerequisites,
    setShowPrerequisites,
    showCrossBook,
    setShowCrossBook,
    setShowNotes,
    showRetention,
    setShowRetention,
    masteryData,
    onSetSearch,
    allEntityTypes,
    activeTypes,
    onToggleEntityType,
    onSelectAllEntityTypes,
    onDeselectAllEntityTypes,
    clusterViewEnabled,
    setClusterViewEnabled,
  } = props

  if (viewMode === "tags") return null

  const noteNodes = filteredGraph
    ? filteredGraph.nodes().filter((n) => filteredGraph.getNodeAttribute(n, "type") === "note")
    : []
  const needsAttention = (masteryData?.concepts ?? []).filter((c) => c.no_flashcards || c.mastery < 0.3)
  const layers = [
    { label: "Diagrams", checked: showDiagramNodes, toggle: () => setShowDiagramNodes((v) => !v), color: TYPE_COLORS.COMPONENT },
    { label: "Prerequisites", checked: showPrerequisites, toggle: () => setShowPrerequisites((v) => !v), color: PREREQ_EDGE_COLOR },
    { label: "Cross-book", checked: showCrossBook, toggle: () => setShowCrossBook((v) => !v), color: SAME_CONCEPT_COLOR },
    { label: "Notes", checked: showNotes, toggle: () => setShowNotes((v) => !v), color: NOTE_NODE_COLOR },
    { label: "Retention", checked: showRetention, toggle: () => setShowRetention((v) => !v), color: MASTERY_BANDS[0].color },
  ]

  return (
    <div className={cn("custom-scrollbar flex flex-col overflow-y-auto bg-rail", className)}>
      <div className={SECTION}>
        <SectionHeading icon={Library}>Library</SectionHeading>
        <div className="relative mb-3">
          <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-2" />
          <Input
            type="search"
            value={docPickerSearch}
            onChange={(e) => {
              onDocPickerSearchChange(e.target.value)
              if (!e.target.value) onClearGlobalSearch()
            }}
            placeholder="Filter documents..."
            aria-label="Filter documents"
            className="h-8 pl-8 pr-8 text-ui"
          />
          {docPickerSearch && (
            <IconButton
              label="Clear filter"
              tooltip={false}
              onClick={() => onDocPickerSearchChange("")}
              className="absolute right-0.5 top-1/2 h-7 w-7 -translate-y-1/2 [&_svg]:size-3.5"
            >
              <X />
            </IconButton>
          )}
        </div>

        <div className="custom-scrollbar -mx-1 max-h-56 space-y-0.5 overflow-y-auto px-1">
          <button
            type="button"
            onClick={() => onDocSelect(null)}
            aria-current={!selectedDocId ? "true" : undefined}
            className={cn(ROW, !selectedDocId ? ROW_ON : ROW_OFF)}
          >
            <BookOpen size={12} aria-hidden className="shrink-0" />
            <span className="truncate">All documents</span>
          </button>

          {filteredDocList.slice(0, 15).map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => onDocSelect(doc.id)}
              aria-current={selectedDocId === doc.id ? "true" : undefined}
              className={cn(ROW, selectedDocId === doc.id ? ROW_ON : ROW_OFF)}
              title={humanizeTitle(doc.title)}
            >
              <FileText size={12} aria-hidden className="shrink-0" />
              <span className="truncate">{humanizeTitle(doc.title)}</span>
            </button>
          ))}

          {filteredDocList.length > 15 && (
            <p className="px-2 py-1 text-caption text-ink-2">
              + {filteredDocList.length - 15} more; type to filter
            </p>
          )}
          {filteredDocList.length === 0 && docPickerSearch && <p className={EMPTY}>No matching documents</p>}
        </div>
      </div>

      {showNotes && (
        <div className={SECTION}>
          <SectionHeading icon={StickyNote}>Notes in context</SectionHeading>
          <div className="custom-scrollbar -mx-1 max-h-40 space-y-0.5 overflow-y-auto px-1">
            {noteNodes.length === 0 ? (
              <p className={EMPTY}>No notes found in graph</p>
            ) : (
              noteNodes.slice(0, 10).map((n) => {
                const label = filteredGraph!.getNodeAttribute(n, "label") as string
                const nodeNoteId = filteredGraph!.getNodeAttribute(n, "note_id") as string
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      onSelectNoteId(nodeNoteId)
                      onClearSelectedNode()
                    }}
                    aria-current={selectedNoteId === nodeNoteId ? "true" : undefined}
                    className={cn(ROW, "items-start", selectedNoteId === nodeNoteId ? ROW_ON : ROW_OFF)}
                  >
                    <StickyNote size={11} aria-hidden className="mt-0.5 shrink-0" />
                    <span className="line-clamp-2">{label}</span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}

      <div className={SECTION}>
        <SectionHeading icon={Eye}>Layers</SectionHeading>
        <div className="grid grid-cols-2 gap-1.5">
          {layers.map((layer) => (
            <button
              key={layer.label}
              type="button"
              onClick={layer.toggle}
              aria-pressed={layer.checked}
              className={cn(
                "flex items-center gap-2 rounded-md border px-2.5 py-2 text-ui transition-colors",
                layer.checked
                  ? "border-line-strong bg-raised text-ink-1"
                  : "border-transparent text-ink-2 hover:bg-hover hover:text-ink-1",
              )}
            >
              <Dot color={layer.color} on={layer.checked} />
              <span className="truncate font-medium">{layer.label}</span>
            </button>
          ))}
        </div>
      </div>

      {showRetention && needsAttention.length > 0 && (
        <div className={SECTION}>
          <SectionHeading icon={AlertTriangle}>Needs attention</SectionHeading>
          <p className="mb-2 text-caption text-ink-2">Concepts with weak retention or no flashcards</p>
          <div className="custom-scrollbar -mx-1 max-h-52 space-y-0.5 overflow-y-auto px-1">
            {needsAttention.slice(0, 15).map((c) => (
              <button
                key={c.concept}
                type="button"
                onClick={() => onSetSearch(c.concept)}
                className={cn(ROW, ROW_OFF, "justify-between")}
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <Dot color={c.no_flashcards ? BLIND_SPOT_COLOR : masteryColor(c.mastery)} />
                  <span className="truncate">{c.concept}</span>
                </span>
                <span
                  className={cn(
                    "shrink-0 font-mono text-caption",
                    c.no_flashcards ? "text-ink-2" : c.mastery < 0.15 ? "text-negative-fg" : "text-caution-fg",
                  )}
                >
                  {c.no_flashcards ? "blind spot" : `${Math.round(c.mastery * 100)}%`}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1 px-4 py-3">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Filter size={13} aria-hidden className="text-ink-2" />
            <span className="lum-eyebrow">Entity types</span>
          </div>
          <div className="flex gap-0.5">
            <Button variant="ghost" onClick={onSelectAllEntityTypes} className="h-6 px-2 text-caption">All</Button>
            <Button variant="ghost" onClick={onDeselectAllEntityTypes} className="h-6 px-2 text-caption">None</Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {allEntityTypes.map((type) => {
            const on = activeTypes.has(type)
            return (
              <button
                key={type}
                type="button"
                onClick={() => onToggleEntityType(type)}
                aria-pressed={on}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption font-medium transition-colors",
                  on ? "border-hairline bg-raised text-ink-1" : "border-transparent text-ink-2 opacity-60 hover:opacity-100",
                )}
              >
                <Dot color={TYPE_COLORS[type]} on={on} />
                {type.toLowerCase().replace(/_/g, " ")}
              </button>
            )
          })}
        </div>

        <div className="mt-4 border-t border-hairline pt-3">
          <button
            type="button"
            onClick={() => setClusterViewEnabled((v) => !v)}
            aria-pressed={clusterViewEnabled}
            className={cn(
              "flex w-full items-center gap-2 rounded-md border px-3 py-2 text-ui transition-colors",
              clusterViewEnabled ? "border-line-strong bg-raised text-ink-1" : "border-transparent text-ink-2 hover:bg-hover",
            )}
          >
            <Network size={13} aria-hidden />
            <span className="font-medium">Cluster view</span>
            <span className="ml-auto text-caption text-ink-2">&gt;200 nodes</span>
          </button>
        </div>
      </div>
    </div>
  )
}
