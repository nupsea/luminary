// One-click install for an optional component, with live progress.
//
// Replaces the shell instructions the UI used to print (`ollama serve`,
// `ollama pull llama3.2`). A desktop user has no terminal, and the app owns the
// model server, so telling them to run a command was never the right fix.

import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Download, Loader2, RotateCw } from "lucide-react"

import { ChatModelChoice } from "@/components/setup/ChatModelChoice"
import { Button } from "@/components/ui/button"
import { ReportProblem } from "@/components/setup/ReportProblem"
import { useComponents } from "@/hooks/useSetup"
import { formatBytes, installComponent, refreshModelState } from "@/lib/setupApi"
import { cn } from "@/lib/utils"

// Sits inline in banners and setup rows, so smaller than a standard button.
const COMPACT = "h-7 gap-1.5 self-start px-2.5 text-caption [&_svg]:size-3.5"

interface Props {
  componentId: string
  className?: string
  onInstalled?: () => void
  /** False where the surrounding screen already offers one report for everything. */
  reportable?: boolean
}

export function InstallComponentButton({
  componentId,
  className,
  onInstalled,
  reportable = true,
}: Props) {
  const queryClient = useQueryClient()
  const { data: components } = useComponents()
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [choosing, setChoosing] = useState(false)

  const component = components?.find((c) => c.id === componentId)
  if (!component || component.installed || !component.offered) return null

  // A tool has no installer; the advice shown with the component says how to add it.
  if (component.installable === false) {
    return (
      <span className={cn("inline-flex flex-col gap-1", className)}>
        <Button
          onClick={() => void queryClient.invalidateQueries({ queryKey: ["setup"] })}
          className={COMPACT}
        >
          <RotateCw aria-hidden /> Check again
        </Button>
      </span>
    )
  }

  // More than one model fits: the user picks, never the app.
  if (component.choices && component.choices.length > 1) {
    return (
      <span className={cn("inline-flex flex-col gap-1.5", className)}>
        <Button onClick={() => setChoosing((open) => !open)} aria-expanded={choosing} className={COMPACT}>
          <Download aria-hidden /> Choose a {component.label.toLowerCase()}
        </Button>
        {choosing && <ChatModelChoice choices={component.choices} />}
      </span>
    )
  }

  async function run() {
    setBusy(true)
    setError(null)
    let failed = false
    try {
      await installComponent(componentId, (event) => {
        if (event.state === "failed") {
          failed = true
          setError(event.detail ?? "Install failed")
          return
        }
        if (event.total_bytes) {
          setProgress(
            `${formatBytes(event.completed_bytes ?? 0)} of ${formatBytes(event.total_bytes)}`,
          )
        } else if (event.detail) {
          setProgress(event.detail)
        }
      })
      // A model install can switch the chat model and turn the host verdict.
      await refreshModelState(queryClient)
      if (!failed) onInstalled?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Install failed")
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <span className={cn("inline-flex flex-col gap-1", className)}>
      <Button onClick={() => void run()} disabled={busy} className={COMPACT}>
        {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
        {busy ? "Installing" : error ? "Try again" : `Install ${component.label.toLowerCase()}`}
        {!busy && <span className="text-ink-2">({formatBytes(component.size_bytes)})</span>}
      </Button>
      {progress && <span className="text-xs tabular-nums text-muted-foreground">{progress}</span>}
      {error && (
        <>
          <span className="text-xs text-muted-foreground">{error}</span>
          {reportable && (
            <ReportProblem problem={`${component.label} download failed`} detail={error} />
          )}
        </>
      )}
    </span>
  )
}
