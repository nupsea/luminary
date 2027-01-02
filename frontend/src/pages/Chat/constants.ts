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

// An answer written from a stored summary has no passages to link to.
export const SUMMARY_SOURCE: Record<string, string> = {
  executive_summary: "From the document summary",
  library_summary: "From the library summary",
}

export const STRATEGY_LABEL: Record<string, string> = {
  executive_summary: "Document summary",
  library_summary: "Library summary",
  hybrid_retrieval: "Hybrid retrieval (vector + keyword)",
  graph_traversal: "Graph traversal",
  comparative: "Comparative search",
  augmented_hybrid: "Augmented hybrid retrieval",
}
