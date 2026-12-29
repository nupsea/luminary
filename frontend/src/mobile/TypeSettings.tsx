import { SegmentedControl } from "@/components/ui/segmented-control"

import { type Page, type TextSize, useReadingPrefs } from "./readingPrefs"

const SIZE_OPTIONS: { value: TextSize; label: string }[] = [
  { value: "s", label: "S" },
  { value: "m", label: "M" },
  { value: "l", label: "L" },
  { value: "xl", label: "XL" },
]
const PAGE_OPTIONS: { value: Page; label: string }[] = [
  { value: "system", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "paper", label: "Sepia" },
  { value: "dark", label: "Dark" },
]

/**
 * Text size and page colour, kept on this phone for every document and note. *onBeforeChange*
 * runs before a new size reflows the text, so a reader can note the place to keep.
 */
export function TypeSettings({ onBeforeChange }: { onBeforeChange?: () => void } = {}) {
  const [prefs, update] = useReadingPrefs()
  return (
    <section aria-label="Text size and page" className="flex flex-col gap-3 border-y border-hairline py-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui text-ink-2">Text size</span>
        <SegmentedControl
          label="Text size"
          value={prefs.size}
          options={SIZE_OPTIONS}
          onChange={(size) => {
            onBeforeChange?.()
            update({ size })
          }}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui text-ink-2">Page</span>
        <SegmentedControl
          label="Page"
          value={prefs.page}
          options={PAGE_OPTIONS}
          onChange={(page) => update({ page })}
        />
      </div>
    </section>
  )
}
