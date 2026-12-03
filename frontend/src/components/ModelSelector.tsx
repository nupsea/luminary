// ModelSelector -- shows the model a surface is using and overrides it per request.
//
// Shared by Ask, Study, Practice and the blog dialog: a wrong answer and a wrong
// card prompt the same question ("which model wrote this?"). "Auto" follows
// Settings; a concrete id overrides only this surface, and the info panel says so.

import { Cpu, Info } from "lucide-react"
import { useState } from "react"

import { Button, IconButton } from "@/components/ui/button"
import { shortModelLabel } from "@/lib/chatSettingsUtils"
import { modelScopeCopy, type ModelSurface } from "@/lib/modelScope"
import { cn } from "@/lib/utils"

interface ModelSelectorProps {
  value: string // per-request override; "" = Auto, the Settings route
  onChange: (model: string) => void
  localModels: string[]
  cloudModels: string[]
  effectiveDefault: string
  surface: ModelSurface
}

export function ModelSelector({
  value,
  onChange,
  localModels,
  cloudModels,
  effectiveDefault,
  surface,
}: ModelSelectorProps) {
  const [open, setOpen] = useState(false)
  const copy = modelScopeCopy(surface, value, effectiveDefault)
  const pinned = value !== ""

  return (
    <div className="relative flex items-center gap-1">
      <label
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-md border bg-raised px-2.5 text-ui text-ink-1 transition-colors hover:border-line-strong",
          pinned ? "border-caution" : "border-hairline",
        )}
        title={copy.status}
      >
        <Cpu size={13} className="shrink-0 text-ink-2" />
        <span className="text-ink-2">{pinned ? "Pinned:" : "Model:"}</span>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Model for this surface"
          className="max-w-40 cursor-pointer truncate bg-transparent font-medium text-ink-1 focus:outline-none"
        >
          <option value="">Auto · {shortModelLabel(effectiveDefault)}</option>
          {localModels.length > 0 && (
            <optgroup label="Local (Ollama)">
              {localModels.map((m) => (
                <option key={m} value={m}>
                  {shortModelLabel(m)}
                </option>
              ))}
            </optgroup>
          )}
          {cloudModels.length > 0 && (
            <optgroup label="Cloud">
              {cloudModels.map((m) => (
                <option key={m} value={m}>
                  {shortModelLabel(m)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <IconButton
        label="What this model choice affects"
        tooltip={false}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="h-7 w-7 [&_svg]:size-3.5"
      >
        <Info />
      </IconButton>
      {open && (
        <div
          role="dialog"
          aria-label="What this model choice affects"
          className="absolute right-0 top-full z-30 mt-1 w-72 space-y-2 rounded-lg border border-hairline bg-raised p-3 text-ui text-ink-1 shadow-overlay"
        >
          <p className="font-medium">{copy.status}</p>
          <div>
            <p className="text-ink-2">Changes</p>
            <p>{copy.affects}</p>
          </div>
          <div>
            <p className="text-ink-2">Does not change</p>
            <p>{copy.leaves}</p>
          </div>
          {pinned && (
            <Button
              variant="ghost"
              onClick={() => {
                onChange("")
                setOpen(false)
              }}
              className="-ml-3"
            >
              Use Auto
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
