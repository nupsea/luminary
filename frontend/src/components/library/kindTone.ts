import type { DocumentKind } from "./types"

/**
 * One categorical colour per document kind, from the chart-* tokens. Marks only (a dot, the card's
 * stripe, the cover's watermark): several chart tokens miss 4.5:1 as small text, so a kind's
 * label stays in ink and the colour sits beside it.
 */
export const KIND_TONE: Record<DocumentKind, { fill: string; text: string }> = {
  book: { fill: "bg-chart-1", text: "text-chart-1" },
  code: { fill: "bg-chart-2", text: "text-chart-2" },
  technical: { fill: "bg-chart-3", text: "text-chart-3" },
  audio: { fill: "bg-chart-4", text: "text-chart-4" },
  paper: { fill: "bg-chart-5", text: "text-chart-5" },
  video: { fill: "bg-chart-6", text: "text-chart-6" },
  conversation: { fill: "bg-chart-7", text: "text-chart-7" },
  notes: { fill: "bg-chart-8", text: "text-chart-8" },
}
