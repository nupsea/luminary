// A role that can run on one of several downloadable models: each with its trade-off,
// and one action that downloads it if needed and then switches to it.

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Check, Download, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { ReportProblem } from "@/components/setup/ReportProblem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatBytes, installOrThrow, refreshModelState } from "@/lib/setupApi"
import { cn } from "@/lib/utils"

export interface ModelChoiceItem {
  model: string
  size_bytes: number
  trade_off: string
  recommended: boolean
  selected: boolean
  installed: boolean
}

export function ModelChoiceList<T extends ModelChoiceItem>({
  title,
  choices,
  name,
  installId,
  isActive,
  extraBytes = 0,
  useLabel,
  usedLabel,
  switched,
  onInstalled,
}: {
  title: string
  choices: T[]
  name: (choice: T) => string
  installId: (choice: T) => string
  isActive: (choice: T) => boolean
  /** Downloaded along with any choice not yet installed. */
  extraBytes?: number
  useLabel: string
  usedLabel: string
  switched: (choice: T) => string
  onInstalled?: () => void
}) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<{ model: string; detail: string } | null>(null)

  async function use(choice: T) {
    setBusy(choice.model)
    setError(null)
    try {
      await installOrThrow(installId(choice), (event) => {
        if (event.total_bytes) {
          setProgress(
            `${formatBytes(event.completed_bytes ?? 0)} of ${formatBytes(event.total_bytes)}`,
          )
        } else if (event.detail) {
          setProgress(event.detail)
        }
      })
      await refreshModelState(queryClient)
      toast.success(switched(choice))
      onInstalled?.()
    } catch (e) {
      setError({ model: choice.model, detail: e instanceof Error ? e.message : "Install failed" })
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-caption font-medium text-ink-1">{title}</span>
      {choices.map((choice) => {
        const running = busy === choice.model
        const failed = error?.model === choice.model ? error.detail : null
        const download = (choice.installed ? 0 : choice.size_bytes) + extraBytes
        const active = isActive(choice)
        return (
          <div
            key={choice.model}
            className={cn(
              "flex flex-col gap-1.5 rounded-md border p-2.5",
              active ? "border-primary bg-primary/5" : "border-border",
            )}
          >
            <div className="flex items-center gap-2">
              <span className="font-mono text-caption font-medium text-ink-1">{name(choice)}</span>
              {choice.recommended && <Badge variant="brand">Recommended</Badge>}
            </div>
            <p className="text-caption text-ink-2">{choice.trade_off}</p>
            {active && choice.installed ? (
              <Badge variant="positive" className="self-start">
                <Check aria-hidden className="size-3" /> {usedLabel}
              </Badge>
            ) : (
              <Button onClick={() => void use(choice)} disabled={busy !== null} className="self-start">
                {running ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
                {running
                  ? (progress ?? "Installing")
                  : download === 0
                    ? useLabel
                    : `Install and use (${formatBytes(download)})`}
              </Button>
            )}
            {failed && (
              <>
                <span className="text-caption text-ink-2">{failed}</span>
                <ReportProblem problem={`${title} ${choice.model} could not be installed`} detail={failed} />
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}
