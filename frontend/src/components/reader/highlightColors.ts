/**
 * Highlight swatch classes shared by SectionPreviewWithHighlights and DocumentReader. Kept
 * in its own module so the panel file exports only components (fast refresh).
 */

export const COLOR_CLASSES: Record<string, string> = {
  yellow: "bg-mark-yellow dark:bg-mark-yellow/50",
  green: "bg-mark-green dark:bg-mark-green/50",
  blue: "bg-mark-blue dark:bg-mark-blue/50",
  pink: "bg-mark-pink dark:bg-mark-pink/50",
}
