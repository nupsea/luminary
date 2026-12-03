import { useState, type ReactNode } from "react"
import { Laptop, Monitor } from "lucide-react"
import { Kbd } from "@/components/ui/kbd"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { isMacPlatform } from "@/lib/keyboard"
import { cn } from "@/lib/utils"
import { noteShortcutSections, type ShortcutSurface } from "./shortcutSections"

/** The shortcut list with its platform switch; the dialog and the composer frame it. */
export function NoteShortcuts({
  surface,
  heading,
  compact = false,
}: {
  surface: ShortcutSurface
  heading: ReactNode
  compact?: boolean
}) {
  const [activeOs, setActiveOs] = useState<"mac" | "win">(() => (isMacPlatform() ? "mac" : "win"))
  const isMac = activeOs === "mac"
  const sections = noteShortcutSections(isMac, surface)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn("flex shrink-0 items-center justify-between gap-3", compact ? "pb-2" : "pb-3")}>
        {heading}
        <SegmentedControl
          label="Shortcuts for"
          value={activeOs}
          onChange={setActiveOs}
          className="[&_[role=radio]]:h-6 [&_[role=radio]]:px-2 [&_[role=radio]]:text-caption"
          options={[
            { value: "mac", label: <><Laptop aria-hidden />macOS</> },
            { value: "win", label: <><Monitor aria-hidden />{compact ? "Win / Linux" : "Windows / Linux"}</> },
          ]}
        />
      </div>

      <div className={cn("min-h-0 flex-1 overflow-y-auto pr-1 text-body", compact ? "space-y-3" : "space-y-5")}>
        {sections.map((section) => (
          <div key={section.title} className="space-y-1.5">
            <h3 className="lum-eyebrow px-1">{section.title}</h3>
            <div className="divide-y divide-hairline rounded-lg border border-hairline bg-sunken px-3 py-1">
              {section.items.map((item) => (
                <div key={item.description} className="flex items-center justify-between gap-4 py-2 text-caption">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-ink-1">{item.description}</span>
                    {item.detail && <p className="mt-0.5 text-ink-2">{item.detail}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {item.keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
