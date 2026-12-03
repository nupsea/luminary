// Pure presentation helpers for the Viz page.

/** Retention bands, strongest first: the overlay colours nodes by the first band they reach. */
export const MASTERY_BANDS = [
  { min: 0.7, color: "#22c55e", label: "Strong (>70%)" },
  { min: 0.4, color: "#84cc16", label: "Good (40-70%)" },
  { min: 0.15, color: "#f97316", label: "Weak (15-40%)" },
  { min: 0, color: "#ef4444", label: "Critical (<15%)" },
] as const

/** Map a 0..1 mastery score to a sigma node colour for the
 *  retention overlay. */
export function masteryColor(mastery: number): string {
  return (MASTERY_BANDS.find((b) => mastery >= b.min) ?? MASTERY_BANDS[MASTERY_BANDS.length - 1]).color
}

/**
 * Resolve the target document ID for a graph node when navigating.
 *
 * If activeDocumentId is in the node's document_ids, stay in activeDocumentId.
 * Otherwise prefer node.document_id, or the first document in node.document_ids,
 * or fall back to activeDocumentId.
 */
export function resolveNodeTargetDocument(
  node: { document_id?: string; document_ids?: string[] },
  activeDocumentId: string | null,
): string | null {
  if (activeDocumentId && node.document_ids?.includes(activeDocumentId)) {
    return activeDocumentId
  }
  if (node.document_id) {
    return node.document_id
  }
  if (node.document_ids && node.document_ids.length > 0) {
    return node.document_ids[0]
  }
  return activeDocumentId
}

/**
 * Format the "Find in document" navigation URL for a graph node.
 */
export function getNodeFindInDocUrl(
  node: { label: string; document_id?: string; document_ids?: string[] },
  activeDocumentId: string | null,
): string {
  const docId = resolveNodeTargetDocument(node, activeDocumentId)
  if (docId) {
    return `/library?doc=${encodeURIComponent(docId)}&search=${encodeURIComponent(node.label)}`
  }
  return `/library?search=${encodeURIComponent(node.label)}`
}

