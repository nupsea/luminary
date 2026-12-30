// Install the optional pieces, and choose which model actually gets used.
//
// Both halves were unreachable after first run: the catalogue was only ever
// rendered by the setup screen, and the local chat and vision models came from
// config with no way to change them. Installing a model you then could not
// select is not a setting.

import { useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Check, Loader2, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { ChatModelChoice } from "@/components/setup/ChatModelChoice"
import { DictationModelChoice } from "@/components/setup/DictationModelChoice"
import { InstallComponentButton } from "@/components/setup/InstallComponentButton"
import { RerankModelChoice } from "@/components/setup/RerankModelChoice"
import { ModelDriftNotice, type ModelDrift, type ModelRole } from "@/components/settings/ModelDriftNotice"
import { useComponents } from "@/hooks/useSetup"
import { localChatModelHint } from "@/lib/cloudModels"
import { providerSetup } from "@/lib/engineOffer"
import { formatBytes, uninstallComponent, type Component } from "@/lib/setupApi"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"

interface ModelChoice {
  local_chat_model: string
  vision_model: string
  available_local_models: string[]
  ollama_reachable: boolean
  mode: string
  provider: string
}

interface Props {
  llm: ModelChoice | undefined
  narrowedDefaults?: Partial<Record<ModelRole, ModelDrift>>
  onSave: (updates: { local_chat_model?: string; vision_model?: string }) => Promise<void>
}

function ComponentRow({ component }: { component: Component }) {
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)

  const remove = useMutation({
    mutationFn: () => uninstallComponent(component.id),
    onSuccess: async () => {
      setConfirming(false)
      toast.success(`Removed ${component.label.toLowerCase()}`)
      await queryClient.invalidateQueries({ queryKey: ["setup"] })
      await queryClient.invalidateQueries({ queryKey: ["llm-settings"] })
    },
    onError: () => toast.error(`Couldn't remove ${component.label.toLowerCase()}`),
  })

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-hairline p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui font-medium text-ink-1">{component.label}</span>
            {component.installed && (
              <Badge variant="positive">
                <Check aria-hidden className="size-3" /> Installed
              </Badge>
            )}
            {!component.installed && component.recommended && <Badge variant="brand">Recommended</Badge>}
          </div>
          <p className="text-caption text-ink-2">{component.description}</p>
          {component.advice && !component.installed && <p className="text-caption text-ink-1">{component.advice}</p>}
        </div>
        <span className="shrink-0 text-caption tabular-nums text-ink-2">{formatBytes(component.size_bytes)}</span>
      </div>

      {component.choices && component.choices.length > 1 && (
        <ChatModelChoice choices={component.choices} />
      )}
      {component.dictation_choices && component.dictation_choices.length > 0 && (
        <DictationModelChoice transcription={component} />
      )}
      {component.rerank_choices && component.rerank_choices.length > 0 && (
        <RerankModelChoice reranker={component} />
      )}

      {component.enables.length > 0 && (
        <p className="text-caption text-ink-2">Enables: {component.enables.join(", ")}</p>
      )}
      <p className="text-caption text-ink-3">{component.licence}</p>

      {component.installed ? (
        confirming ? (
          <div className="flex items-center gap-2">
            <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
              {remove.isPending && <Loader2 aria-hidden className="animate-spin" />}
              Remove {component.ref}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setConfirming(true)} className="-ml-3 self-start">
            <Trash2 aria-hidden /> Remove
          </Button>
        )
      ) : (component.choices && component.choices.length > 1) ||
        component.dictation_choices?.length ||
        component.rerank_choices?.length ? null : (
        <InstallComponentButton componentId={component.id} />
      )}
    </div>
  )
}

function ModelPicker({
  label,
  hint,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  hint: string
  value: string
  options: string[]
  onChange: (value: string) => void
  disabled: boolean
}) {
  // A model set in config but not pulled would otherwise vanish from the list
  // and silently reset the selection to something else.
  const choices = value && !options.includes(value) ? [value, ...options] : options

  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui font-medium text-ink-1">{label}</span>
      <Select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {choices.length === 0 && <option value="">No models installed</option>}
        {choices.map((m) => (
          <option key={m} value={m}>
            {m.replace(/^ollama\//, "")}
          </option>
        ))}
      </Select>
      <span className="text-caption text-ink-2">{hint}</span>
    </label>
  )
}

export function ModelsAndComponents({ llm, narrowedDefaults, onSave }: Props) {
  const { data: components = [], isLoading } = useComponents()
  const [chat, setChat] = useState("")
  const [vision, setVision] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!llm) return
    setChat(llm.local_chat_model)
    setVision(llm.vision_model)
  }, [llm])

  const options = llm?.available_local_models ?? []
  const dirty = !!llm && (chat !== llm.local_chat_model || vision !== llm.vision_model)

  async function save() {
    setSaving(true)
    try {
      await onSave({ local_chat_model: chat, vision_model: vision })
      toast.success("Models updated")
    } catch {
      toast.error("Couldn't save the model choice")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <ModelDriftNotice
        narrowedDefaults={narrowedDefaults ?? {}}
        availableLocalModels={options}
        onSave={onSave}
      />
      <div className="flex flex-col gap-3">
        <ModelPicker
          label="Local chat model"
          hint={localChatModelHint(
            llm?.mode,
            providerSetup(llm?.provider ?? "")?.label ?? "your provider",
          )}
          value={chat}
          options={options}
          onChange={setChat}
          disabled={!llm?.ollama_reachable}
        />
        <ModelPicker
          label="Local vision model"
          hint="Reads figures and diagrams during ingestion. Install one below to enable it."
          value={vision}
          options={options}
          onChange={setVision}
          disabled={!llm?.ollama_reachable}
        />
        {!llm?.ollama_reachable && (
          <Notice tone="caution">The local model server isn't responding, so the installed models can't be listed.</Notice>
        )}
        <Button variant="primary" size="md" onClick={() => void save()} disabled={!dirty || saving}>
          {saving ? "Saving…" : "Save model choice"}
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <h4 className="lum-eyebrow">Downloadable components</h4>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : components.length === 0 ? (
          <p className="text-caption text-ink-2">Nothing optional to install.</p>
        ) : (
          components.map((c) => <ComponentRow key={c.id} component={c} />)
        )}
      </div>
    </div>
  )
}
