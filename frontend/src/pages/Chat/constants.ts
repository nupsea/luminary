// Visual maps for confidence/transparency badges and strategy labels.

import type { Confidence } from "./types"
import type { BadgeVariant } from "@/components/ui/badge"

export const CONFIDENCE_BADGE: Record<Confidence, BadgeVariant> = {
  high: "positive",
  medium: "info",
  low: "neutral",
}

// Green/amber/red: low confidence is a warning about this answer, not a neutral state.
export const TRANSPARENCY_BADGE: Record<string, BadgeVariant> = {
  high: "positive",
  medium: "caution",
  low: "negative",
}

export const STRATEGY_LABEL: Record<string, string> = {
  executive_summary: "Executive summary",
  hybrid_retrieval: "Hybrid retrieval (vector + keyword)",
  graph_traversal: "Graph traversal",
  comparative: "Comparative search",
  augmented_hybrid: "Augmented hybrid retrieval",
}
