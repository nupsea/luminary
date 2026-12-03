// Tells the user when the host is running a different model than the one
// configured, and lets them adopt the resolved model without losing the
// download-before-pin-flip guarantee (docs/roadmap.md #5).
//
// narrowed_defaults (GET /settings/models) has carried this signal since
// model_router.narrowed_defaults() shipped; nothing rendered it. Framed as
// fit, never quality: the resolved model is not "better," it is what this
// machine can actually hold or resolve to.

import { useState } from "react"
import { AlertTriangle, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { isLocalModel } from "@/lib/cloudModels"
import { installOrThrow, type InstallProgress } from "@/lib/setupApi"

export interface ModelDrift {
  configured: string
  resolved: string
  reason: string
}

export type ModelRole = "chat" | "vision"

const ROLE_LABEL: Record<ModelRole, string> = { chat: "chat model", vision: "vision model" }
const ROLE_FIELD: Record<ModelRole, "local_chat_model" | "vision_model"> = {
  chat: "local_chat_model",
  vision: "vision_model",
}

function bare(model: string): string {
  return model.replace(/^ollama\//, "")
}

interface Props {
  narrowedDefaults: Partial<Record<ModelRole, ModelDrift>>
  availableLocalModels: string[]
  onSave: (updates: { local_chat_model?: string; vision_model?: string }) => Promise<void>
}

export function ModelDriftNotice({ narrowedDefaults, availableLocalModels, onSave }: Props) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set())
  const [busyRole, setBusyRole] = useState<ModelRole | null>(null)
  const [progress, setProgress] = useState<string | null>(null)

  const key = (role: ModelRole, d: ModelDrift) => `${role}:${d.configured}:${d.resolved}`
  // Only a local model can be installed and pinned here; a cloud model reaching
  // this notice was sent to the local installer and answered 404.
  const roles = (Object.keys(narrowedDefaults) as ModelRole[]).filter((role) => {
    const d = narrowedDefaults[role]
    return !!d && isLocalModel(d.resolved) && !dismissed.has(key(role, d))
  })
  if (roles.length === 0) return null

  async function switchTo(role: ModelRole, drift: ModelDrift) {
    setBusyRole(role)
    setProgress(null)
    try {
      if (!availableLocalModels.includes(drift.resolved)) {
        await installOrThrow(`model:${bare(drift.resolved)}`, (event: InstallProgress) => {
          if (event.total_bytes) {
            setProgress(`${(((event.completed_bytes ?? 0) / event.total_bytes) * 100).toFixed(0)}%`)
          } else if (event.detail) {
            setProgress(event.detail)
          }
        })
      }
      await onSave({ [ROLE_FIELD[role]]: drift.resolved })
      toast.success(`Now using ${bare(drift.resolved)} for the ${ROLE_LABEL[role]}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Couldn't switch the ${ROLE_LABEL[role]}`)
    } finally {
      setBusyRole(null)
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {roles.map((role) => {
        const drift = narrowedDefaults[role]
        if (!drift) return null
        const busy = busyRole === role
        return (
          <Notice key={role} tone="caution" className="items-start">
            <div className="flex flex-col gap-2">
              <p className="flex items-start gap-2">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>
                  Running <code className="font-mono">{bare(drift.resolved)}</code> for the{" "}
                  {ROLE_LABEL[role]} instead of the configured{" "}
                  <code className="font-mono">{bare(drift.configured)}</code>: {drift.reason}.
                </span>
              </p>
              <div className="flex items-center gap-2">
                <Button onClick={() => void switchTo(role, drift)} disabled={busy}>
                  {busy && <Loader2 aria-hidden className="animate-spin" />}
                  {busy ? (progress ?? "Switching…") : `Switch to ${bare(drift.resolved)}`}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setDismissed((prev) => new Set(prev).add(key(role, drift)))}
                  disabled={busy}
                  className="text-caution-fg hover:text-caution-fg"
                >
                  Dismiss
                </Button>
              </div>
            </div>
          </Notice>
        )
      })}
    </div>
  )
}
