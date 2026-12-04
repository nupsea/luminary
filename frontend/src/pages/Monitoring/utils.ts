// Pure helpers (formatters + colour mappers) consumed by the Monitoring
// page sub-components. No React, no fetches.

export function formatDuration(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)} min`
  if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)} s`
  return `${ms.toFixed(1)} ms`
}

export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(0)}k`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

/** One sequential scale for the heatmap cells and its legend: deeper means more mastered. */
export const MASTERY_SCALE: { below: number; cls: string; label: string }[] = [
  { below: 0.3, cls: "bg-positive/30", label: "<30%" },
  { below: 0.6, cls: "bg-positive/55", label: "30-60%" },
  { below: 0.8, cls: "bg-positive/80", label: "60-80%" },
  { below: Infinity, cls: "bg-positive", label: ">80%" },
]

/** No cards is an outline, not a pale fill, so it cannot be read as low mastery. */
export const NO_CARDS_CLS = "ring-1 ring-inset ring-line-strong"

export function masteryColor(mastery: number | null): string {
  if (mastery === null) return NO_CARDS_CLS
  return MASTERY_SCALE.find((s) => mastery < s.below)!.cls
}
