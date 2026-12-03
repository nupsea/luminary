import { Globe } from "lucide-react"
import { Chip } from "@/components/ui/chip"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"

interface WebSearchSettings {
  provider: string
  enabled: boolean
}

interface ChatSettingsDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The header's own model selector, so both places read and save one choice. */
  modelControl: React.ReactNode
  llmLoading: boolean
  webEnabled: boolean
  onWebToggle: () => void
  webSearchSettings: WebSearchSettings | undefined
}

export function ChatSettingsDrawer({
  open,
  onOpenChange,
  modelControl,
  llmLoading,
  webEnabled,
  onWebToggle,
  webSearchSettings,
}: ChatSettingsDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-80 max-w-[85vw]">
        <SheetHeader>
          <SheetTitle>Chat settings</SheetTitle>
        </SheetHeader>

        <div className="mt-6 space-y-6">
          <div className="space-y-2">
            <p className="text-ui font-medium text-ink-1">Model</p>
            {llmLoading ? <Skeleton className="h-8 w-full" /> : modelControl}
          </div>

          <div className="space-y-2">
            <p className="text-ui font-medium text-ink-1">Web search</p>
            <Chip
              selected={webEnabled}
              disabled={!webSearchSettings?.enabled}
              onClick={onWebToggle}
              tip={webSearchSettings?.enabled ? "Adds current web results to low-confidence answers" : undefined}
            >
              <Globe />
              {webEnabled ? "Web search on" : "Web search off"}
            </Chip>
            {!webSearchSettings?.enabled && (
              <p className="text-caption text-ink-2">Configure a web search provider in Settings to enable.</p>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
