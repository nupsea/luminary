import { BookOpen, Brain, ChevronDown, ChevronRight, StickyNote } from "lucide-react"
import { memo } from "react"

import { Button, IconButton } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import { ChapterProgressRing } from "./ChapterGoalsPanel"
import { SectionPreviewWithHighlights } from "./SectionPreviewWithHighlights"
import { formatMmSs, parseAudioStartTime } from "./mediaUtils"
import { PredictPanel } from "./PredictPanel"
import { hasCodeFence } from "./predictUtils"
import type { components } from "@/types/api"
import type { AnnotationItem, SectionItem } from "./types"
import { sectionTitle } from "./sectionTitle"

export type SectionHeatmapItem = components["schemas"]["SectionHeatmapItem"]

function fragilityBorderClass(score: number | null): string {
  if (score === null) return ""
  if (score <= 0.3) return "border-l-4 border-l-positive"
  if (score <= 0.6) return "border-l-4 border-l-caution"
  return "border-l-4 border-l-negative"
}

function RetentionChip({ heatmap }: { heatmap: SectionHeatmapItem | null }) {
  if (!heatmap || heatmap.fragility_score === null) return null
  const retentionPct = heatmap.avg_retention_pct ?? Math.round((1 - heatmap.fragility_score) * 100)
  const tone =
    heatmap.fragility_score <= 0.3
      ? "bg-positive-soft text-positive-fg"
      : heatmap.fragility_score <= 0.6
        ? "bg-caution-soft text-caution-fg"
        : "bg-negative-soft text-negative-fg"
  const label = `Retention ${Math.round(retentionPct)}%`
  return (
    <span
      title={`${label}${heatmap.due_card_count > 0 ? ` | ${heatmap.due_card_count} due` : ""}`}
      className={cn(PILL, tone)}
    >
      {Math.round(retentionPct)}%
      {heatmap.due_card_count > 0 && (
        <span className="ml-1 opacity-70">·{heatmap.due_card_count}</span>
      )}
    </span>
  )
}

function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ""
  const diffMs = Date.now() - then
  const min = Math.round(diffMs / 60_000)
  if (min < 1) return "just now"
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  const d = Math.round(hr / 24)
  if (d < 30) return `${d}d ago`
  const mo = Math.round(d / 30)
  if (mo < 12) return `${mo}mo ago`
  const y = Math.round(mo / 12)
  return `${y}y ago`
}

const ADMONITION_STYLES: Record<string, string> = {
  note:      "border-l-4 border-l-info bg-info-soft/40",
  warning:   "border-l-4 border-l-negative bg-negative-soft/40",
  tip:       "border-l-4 border-l-positive bg-positive-soft/40",
  caution:   "border-l-4 border-l-caution bg-caution-soft/40",
  important: "border-l-4 border-l-brand bg-brand/5",
}

const ADMONITION_LABEL_COLORS: Record<string, string> = {
  note:      "text-info-fg",
  warning:   "text-negative-fg",
  tip:       "text-positive-fg",
  caution:   "text-caution-fg",
  important: "text-brand",
}

const PILL = "shrink-0 rounded-full px-1.5 py-0.5 text-eyebrow font-semibold tracking-normal tabular-nums"
const SECTION_ACTION = "h-6 gap-1 px-2 text-caption [&_svg]:size-3"
const META_LINK = "h-auto px-0 text-caption font-normal tabular-nums text-ink-2 hover:bg-transparent hover:text-ink-1"

function admonitionClass(type: string | null): string {
  if (!type) return ""
  return ADMONITION_STYLES[type] ?? ""
}

function buildYouTubeTimestampUrl(sourceUrl: string, seconds: number): string {
  const t = Math.floor(seconds)
  return sourceUrl.includes("?") ? `${sourceUrl}&t=${t}` : `${sourceUrl}?t=${t}`
}

interface SectionListItemProps {
  section: SectionItem
  isAudio: boolean
  isVideo: boolean
  isYouTube: boolean
  doc: { id: string; format?: string; source_url?: string | null }
  hasNote: boolean
  heatmapItem: SectionHeatmapItem | null
  searchHit: boolean
  searchSnippet?: string
  progressPct?: number
  annotations: AnnotationItem[]
  feynmanEnabled: boolean
  isActive: boolean
  lastPracticedAt?: string
  childCount: number
  isCollapsed: boolean
  onToggleCollapsed: (id: string) => void
  onRead: (id: string) => void
  onPdfJump: (p: number) => void
  onMediaJump: (t: number) => void
  onToggleNote: (id: string) => void
  onFeynman: (id: string) => void
  onPrefetchFeynman: (id: string) => void
  onShowGoals: (id: string) => void
}

// Memoized so unrelated state changes (e.g. PDF current page) don't re-render
// every section in a 1000-section list.
export const SectionListItem = memo(({
  section,
  isAudio,
  isVideo,
  isYouTube,
  doc,
  hasNote,
  heatmapItem,
  searchHit,
  searchSnippet,
  progressPct,
  annotations,
  feynmanEnabled,
  isActive,
  lastPracticedAt,
  childCount,
  isCollapsed,
  onToggleCollapsed,
  onRead,
  onPdfJump,
  onMediaJump,
  onToggleNote,
  onFeynman,
  onPrefetchFeynman,
  onShowGoals,
}: SectionListItemProps) => {
  const fragilityClass = fragilityBorderClass(heatmapItem?.fragility_score ?? null)
  const sectionBorderClass = section.admonition_type
    ? admonitionClass(section.admonition_type)
    : fragilityClass

  const tooltipText = heatmapItem?.fragility_score != null
    ? `Fragility: ${Math.round(heatmapItem.fragility_score * 100)}% | Due: ${heatmapItem.due_card_count}`
    : sectionTitle(section)

  const mediaStartTime = (isAudio || isVideo || isYouTube) ? parseAudioStartTime(section.heading) : null

  const headingNode = (
    <span className="min-w-0 flex-1 truncate">
      {section.admonition_type && (
        <span
          className={cn(
            "mr-1 rounded-sm px-1 py-0.5 text-eyebrow font-bold uppercase",
            ADMONITION_LABEL_COLORS[section.admonition_type],
          )}
        >
          {section.admonition_type}
        </span>
      )}
      {sectionTitle(section)}
    </span>
  )

  const lastPracticedLabel = lastPracticedAt ? formatRelativeTime(lastPracticedAt) : null

  return (
    <li
      data-section-id={section.id}
      title={tooltipText}
      className={cn(
        "group min-h-12 rounded-lg border p-3 transition-colors",
        isActive
          ? "border-action/50 bg-hover"
          : "border-hairline hover:border-line-strong hover:bg-hover/40",
        section.admonition_type && sectionBorderClass,
        searchHit && "ring-2 ring-focus",
      )}
    >
      <div
        className="flex items-center gap-2 text-body font-semibold text-ink-1"
        style={{ paddingLeft: `${Math.max(0, section.level - 1) * 12}px` }}
      >
        {childCount > 0 ? (
          <IconButton
            label={isCollapsed ? `Expand ${childCount} subsections` : "Collapse subsections"}
            aria-expanded={!isCollapsed}
            onClick={(e) => {
              e.stopPropagation()
              onToggleCollapsed(section.id)
            }}
            className="-ml-1 size-5 [&_svg]:size-3.5"
          >
            {isCollapsed ? <ChevronRight /> : <ChevronDown />}
          </IconButton>
        ) : (
          <span className="-ml-1 inline-block w-5 shrink-0" aria-hidden />
        )}
        <Button
          variant="ghost"
          onClick={() => onRead(section.id)}
          title="Read this section"
          className="h-auto min-w-0 flex-1 justify-start whitespace-normal px-0 py-0 text-left text-body font-semibold text-ink-1 hover:bg-transparent hover:underline"
        >
          {headingNode}
        </Button>
        {isCollapsed && childCount > 0 && (
          <span className={cn(PILL, "bg-sunken text-ink-2")} title={`${childCount} hidden subsections`}>
            +{childCount}
          </span>
        )}
        <RetentionChip heatmap={heatmapItem} />
        {progressPct !== undefined && (
          <IconButton
            label={`${Math.round(progressPct)}% objectives covered`}
            onClick={() => onShowGoals(section.id)}
            className="size-5"
          >
            <ChapterProgressRing pct={progressPct} size={12} />
          </IconButton>
        )}
        {hasNote && (
          <span title="Has note" className="shrink-0 text-ink-2">
            <StickyNote aria-label="Has note" size={12} />
          </span>
        )}
      </div>

      {(lastPracticedLabel || mediaStartTime !== null || (doc.format === "pdf" && section.page_start > 0)) && (
        <div
          className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2"
          style={{ paddingLeft: `${Math.max(0, section.level - 1) * 12}px` }}
        >
          {lastPracticedLabel && (
            <span className="inline-flex items-center gap-1">
              <Brain aria-hidden size={10} />
              <span>Practiced {lastPracticedLabel}</span>
            </span>
          )}
          {doc.format === "pdf" && section.page_start > 0 && (
            <Button
              variant="ghost"
              onClick={() => onPdfJump(section.page_start)}
              // The number printed on the page when the book numbers its front
              // matter separately, so the contents agree with the page and with
              // an Ask citation. The jump is still by sheet, which is what the
              // viewer scrolls to.
              title={
                section.page_label_start
                  ? `Open PDF at page ${section.page_label_start} (sheet ${section.page_start})`
                  : `Open PDF at page ${section.page_start}`
              }
              className={META_LINK}
            >
              p.{section.page_label_start || section.page_start}
            </Button>
          )}
          {mediaStartTime !== null && (
            isYouTube && doc?.source_url ? (
              <a
                href={buildYouTubeTimestampUrl(doc.source_url, mediaStartTime)}
                target="_blank"
                rel="noopener noreferrer"
                title={`Open YouTube at ${formatMmSs(mediaStartTime)}`}
                className="tabular-nums hover:text-ink-1"
              >
                {formatMmSs(mediaStartTime)}
              </a>
            ) : (
              <Button
                variant="ghost"
                onClick={() => onMediaJump(mediaStartTime)}
                title={`Play from ${formatMmSs(mediaStartTime)}`}
                className={META_LINK}
              >
                {formatMmSs(mediaStartTime)}
              </Button>
            )
          )}
        </div>
      )}

      <div
        className="mt-2 flex flex-wrap items-center gap-1.5"
        style={{ paddingLeft: `${Math.max(0, section.level - 1) * 12}px` }}
      >
        <Button onClick={() => onRead(section.id)} title="Read from this section" className={SECTION_ACTION}>
          <BookOpen aria-hidden />
          Read
        </Button>
        {feynmanEnabled && (
          <Button
            onClick={() => onFeynman(section.id)}
            onMouseEnter={() => onPrefetchFeynman(section.id)}
            onFocus={() => onPrefetchFeynman(section.id)}
            title="Explain this section in your own words (Feynman technique)"
            className={cn(SECTION_ACTION, "border-mode-explain/40 text-ink-1")}
          >
            <Brain aria-hidden />
            Practice
          </Button>
        )}
        <Button onClick={() => onToggleNote(section.id)} title={hasNote ? "Edit note" : "Add note"} className={SECTION_ACTION}>
          <StickyNote aria-hidden />
          Note
        </Button>
      </div>

      {section.preview && (
        <SectionPreviewWithHighlights
          preview={section.preview}
          annotations={annotations}
          sectionId={section.id}
          searchSnippet={searchSnippet}
        />
      )}
      {section.preview && hasCodeFence(section.preview) && (
        <PredictPanel
          sectionId={section.id}
          documentId={doc.id}
          preview={section.preview}
        />
      )}
    </li>
  )
})
SectionListItem.displayName = "SectionListItem"
