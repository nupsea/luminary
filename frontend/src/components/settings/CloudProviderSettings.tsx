// Provider -> key -> model, in the order a user needs them. The model list is
// readable before a key exists; a key is checked with the provider before it is
// kept, so a mistyped one is named here rather than as an empty model list.

import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, KeyRound, Loader2 } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiPatch } from "@/lib/apiClient"
import {
  cloudModelsQuery,
  invalidateKeyedQueries,
  type KeyCheck,
  saveProviderKey,
} from "@/lib/cloudKeys"
import {
  type CloudProvider,
  formatModelOption,
  hasKeyFor,
  keyField,
  type KeyFlags,
  modelForProvider,
} from "@/lib/cloudModels"
import { PROVIDER_SETUP, providerSetup } from "@/lib/engineOffer"
import { cn } from "@/lib/utils"

interface Props {
  llm: (KeyFlags & { keyring_available?: boolean; provider: string; model: string }) | undefined
  provider: CloudProvider
  onProviderChange: (p: CloudProvider) => void
  model: string
  onModelChange: (m: string) => void
  apiKey: string
  onApiKeyChange: (k: string) => void
  enabled: boolean
}

export function CloudProviderSettings({
  llm,
  provider,
  onProviderChange,
  model,
  onModelChange,
  apiKey,
  onApiKeyChange,
  enabled,
}: Props) {
  const queryClient = useQueryClient()
  const setup = providerSetup(provider)
  const label = setup?.label ?? provider
  const hasKey = hasKeyFor(provider, llm)

  const [replacing, setReplacing] = useState(false)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const [checking, setChecking] = useState(false)
  const [lastCheck, setLastCheck] = useState<KeyCheck | null>(null)
  const [useCustomModel, setUseCustomModel] = useState(false)
  // The provider most recently clicked, so a slow list for an earlier click is ignored.
  const latestPick = useRef<CloudProvider>(provider)

  const {
    data: models = [],
    isLoading,
    isError,
  } = useQuery({ ...cloudModelsQuery(provider, hasKey), enabled })

  async function chooseProvider(p: CloudProvider) {
    if (p === provider) return
    latestPick.current = p
    onProviderChange(p)
    onApiKeyChange("")
    setReplacing(false)
    setConfirmingRemove(false)
    setLastCheck(null)
    setUseCustomModel(false)
    if (p === llm?.provider) {
      onModelChange(llm.model)
      return
    }
    onModelChange("")
    try {
      const list = await queryClient.fetchQuery(cloudModelsQuery(p, hasKeyFor(p, llm)))
      if (latestPick.current === p) onModelChange(modelForProvider(list, ""))
    } catch {
      // The model field shows the load error; the user can type an ID.
    }
  }

  async function checkAndSaveKey() {
    const key = apiKey.trim()
    if (!key) return
    setChecking(true)
    try {
      const result = await saveProviderKey(provider, key)
      setLastCheck(result)
      if (result.saved) {
        onApiKeyChange("")
        setReplacing(false)
        invalidateKeyedQueries(queryClient)
      }
    } catch {
      setLastCheck({ status: "unchecked", saved: false, message: "Could not save the key. Is the app's backend running?" })
    } finally {
      setChecking(false)
    }
  }

  async function removeKey() {
    try {
      await apiPatch("/settings/llm", { [keyField(provider)]: "" })
      setLastCheck(null)
      invalidateKeyedQueries(queryClient)
      toast.success(`${label} key removed`)
    } catch {
      toast.error("Could not remove the key")
    }
  }

  const savedModelMissing =
    !useCustomModel &&
    model !== "" &&
    models.length > 0 &&
    !models.some((m) => m.id === model)
  const showKeyInput = !hasKey || replacing

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-hairline p-3">
      <div className="flex flex-col gap-1.5">
        <span className="lum-eyebrow">Provider</span>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Cloud provider">
          {PROVIDER_SETUP.map((p) => {
            const active = p.id === provider
            const keyed = hasKeyFor(p.id, llm)
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void chooseProvider(p.id)}
                className={cn(
                  "flex min-w-0 flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors",
                  active ? "border-action ring-1 ring-inset ring-action" : "border-hairline hover:border-line-strong",
                )}
              >
                <span className="max-w-full truncate text-ui font-medium text-ink-1">{p.label}</span>
                <span className={cn("text-caption", keyed ? "text-positive-fg" : "text-ink-2")}>
                  {keyed ? "Key saved" : "No key"}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <StepLabel n={1}>{label} API key</StepLabel>
        {showKeyInput ? (
          <>
            <div className="flex gap-2">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => onApiKeyChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void checkAndSaveKey()
                }}
                placeholder={`Paste your ${label} key`}
                aria-label={`${label} API key`}
                autoComplete="off"
                className="min-w-0 flex-1"
              />
              <Button variant="primary" size="md" onClick={() => void checkAndSaveKey()} disabled={!apiKey.trim() || checking}>
                {checking ? <Loader2 aria-hidden className="animate-spin" /> : <KeyRound aria-hidden />}
                {checking ? "Checking..." : "Save key"}
              </Button>
              {replacing && (
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => {
                    setReplacing(false)
                    onApiKeyChange("")
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
            <p className="text-caption text-ink-2">
              No key yet? Create one at{" "}
              <a
                href={setup?.consoleUrl ?? "#"}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-ink-1"
              >
                {setup?.consoleLabel}
              </a>
              . The key is checked with {label} before it is saved.
            </p>
          </>
        ) : confirmingRemove ? (
          <Notice
            tone="negative"
            className="flex-col items-stretch sm:flex-row sm:items-center"
            action={
              <div className="flex gap-2">
                <Button onClick={() => setConfirmingRemove(false)}>Cancel</Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    setConfirmingRemove(false)
                    void removeKey()
                  }}
                >
                  Remove key
                </Button>
              </div>
            }
          >
            Remove the saved {label} key? Cloud work stops until a key is saved again.
          </Notice>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-md bg-sunken px-3 py-1.5">
            <span className="flex items-center gap-1.5 text-ui text-ink-1">
              <CheckCircle2 aria-hidden className="size-4 text-positive-fg" />
              Key saved
            </span>
            <span className="flex gap-1">
              <Button variant="ghost" onClick={() => setReplacing(true)}>
                Replace
              </Button>
              <Button variant="ghost" onClick={() => setConfirmingRemove(true)} className="hover:text-negative-fg">
                Remove
              </Button>
            </span>
          </div>
        )}
        {lastCheck && (
          <p
            role="status"
            className={cn(
              "text-caption",
              lastCheck.status === "verified" && "text-positive-fg",
              lastCheck.status === "rejected" && "text-negative-fg",
              lastCheck.status === "unchecked" && "text-caution-fg",
            )}
          >
            {lastCheck.message}
          </p>
        )}
        <p className="text-caption text-ink-2">
          {llm?.keyring_available === false
            ? "This install has no OS keychain, so the key is saved in your library database."
            : "Stored in your OS keychain, never in the library."}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <StepLabel n={2}>
          Model
          {isLoading && <Loader2 aria-hidden className="size-3 animate-spin" />}
        </StepLabel>
        {isLoading ? (
          <Skeleton className="h-9 w-full" />
        ) : useCustomModel || models.length === 0 ? (
          <Input
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            placeholder={`A ${label} model ID`}
            aria-label={`${label} model ID`}
          />
        ) : (
          <Select value={model} onChange={(e) => onModelChange(e.target.value)} aria-label={`${label} model`}>
            {model === "" && (
              <option value="" disabled>
                Choose a model
              </option>
            )}
            {savedModelMissing && <option value={model}>{model} (not in {label}'s list)</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {formatModelOption(m)}
              </option>
            ))}
          </Select>
        )}
        {isError && (
          <p className="text-caption text-negative-fg">Could not load {label}'s models. Enter a model ID instead.</p>
        )}
        {savedModelMissing && (
          <p className="text-caption text-caution-fg">
            {model} is not in {label}'s current list, so it may have been retired. Pick another to be safe.
          </p>
        )}
        {!isLoading && !hasKey && models.length > 0 && (
          <p className="text-caption text-ink-2">
            {label}'s current models. Once your key is saved, this lists exactly what it can use.
          </p>
        )}
        {models.length > 0 && (
          <Button variant="ghost" onClick={() => setUseCustomModel(!useCustomModel)} className="-ml-3 self-start">
            {useCustomModel ? "Pick from the list" : "Enter a model ID instead"}
          </Button>
        )}
      </div>
    </div>
  )
}

function StepLabel({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-ui font-medium text-ink-1">
      <span aria-hidden className="flex size-4 items-center justify-center rounded-full bg-sunken text-eyebrow tabular-nums text-ink-2 ring-1 ring-inset ring-hairline">
        {n}
      </span>
      {children}
    </span>
  )
}
