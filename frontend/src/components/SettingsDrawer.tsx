import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2, Monitor, Moon, RefreshCw, Settings, Sun } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { type CloudProvider, hasKeyFor, saveBlocker } from "@/lib/cloudModels"
import { pendingRouting } from "@/lib/llmRouting"
import { providerSetup } from "@/lib/engineOffer"
import { ALWAYS_LOCAL, ENGINE_MODES, engineMode } from "@/lib/engineModes"
import { cn } from "@/lib/utils"
import { useAppStore } from "@/store"

import { apiFetch, apiGet, apiPatch, apiPost } from "@/lib/apiClient"
import { RoutingTable } from "@/components/settings/RoutingTable"
import { CloudProviderSettings } from "@/components/settings/CloudProviderSettings"
import { invalidateKeyedQueries, saveProviderKey } from "@/lib/cloudKeys"
import { getTheme, setTheme, type Theme } from "@/lib/theme"
import { DevicesSettings } from "@/components/settings/DevicesSettings"
import { LibraryManager } from "@/components/libraries/LibraryManager"
import { ModelsAndComponents } from "@/components/settings/ModelsAndComponents"
import { type ModelDrift } from "@/components/settings/ModelDriftNotice"
import { ConnectorSettings } from "@/components/settings/ConnectorSettings"
import { ReportIssue } from "@/components/settings/ReportIssue"
import { TranscriptVocabularySettings } from "@/components/settings/TranscriptVocabularySettings"
import type { components } from "@/types/api"
import { refreshModelState } from "@/lib/setupApi"

// Types

interface LLMSettings {
  // New DB-backed fields
  mode: "private" | "cloud" | "hybrid"
  provider: string
  model: string
  has_openai_key: boolean
  has_anthropic_key: boolean
  has_google_key: boolean
  // Backward-compat
  processing_mode: string
  active_model: string
  available_local_models: string[]
  // The on-device models actually routed to, resolved from the stored choice
  // or the configured default.
  local_chat_model: string
  vision_model: string
  ollama_reachable: boolean
  keyring_available: boolean
}

interface StorageInfo {
  data_dir: string
  raw_mb: number
  vectors_mb: number
  models_mb: number
}

// API functions

const fetchLLMSettings = (): Promise<LLMSettings> =>
  apiGet<LLMSettings>("/settings/llm")

type ModelResidencyResponse = components["schemas"]["ModelResidencyResponse"]

const fetchModelResidency = (): Promise<ModelResidencyResponse> =>
  apiGet<ModelResidencyResponse>("/settings/models")

const patchLLMSettings = (updates: {
  mode?: string
  provider?: string
  model?: string
  local_chat_model?: string
  vision_model?: string
  openai_api_key?: string | null
  anthropic_api_key?: string | null
  google_api_key?: string | null
}): Promise<void> => apiPatch("/settings/llm", updates)

const fetchStorage = (): Promise<StorageInfo> =>
  apiGet<StorageInfo>("/settings/storage")

interface RegenStatus {
  status: "idle" | "running" | "done" | "error"
  started_at: string | null
  finished_at: string | null
  concepts: number | null
  error: string | null
}

const fetchRegenStatus = (): Promise<RegenStatus> =>
  apiGet<RegenStatus>("/concepts/regenerate/status")

interface RetrievalSettings {
  rerank_enabled: boolean
}

const fetchRetrievalSettings = (): Promise<RetrievalSettings> =>
  apiGet<RetrievalSettings>("/settings/retrieval")

const patchRetrievalSettings = (updates: RetrievalSettings): Promise<RetrievalSettings> =>
  apiPatch("/settings/retrieval", updates)

function RetrievalControl() {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: ["retrieval-settings"],
    queryFn: fetchRetrievalSettings,
    staleTime: 60_000,
  })
  const mutation = useMutation({
    mutationFn: patchRetrievalSettings,
    onSuccess: (fresh) => queryClient.setQueryData(["retrieval-settings"], fresh),
    onError: () => toast.error("Could not update retrieval settings"),
  })
  return (
    <SettingsSection title="Retrieval">
      <SettingRow
        label="Answer reranking"
        help="Re-score search results with a local cross-encoder before answering. Better answers on paraphrased questions; adds a fraction of a second per question on CPU."
      >
        <input
          type="checkbox"
          checked={data?.rerank_enabled ?? true}
          disabled={!data || mutation.isPending}
          onChange={(e) => mutation.mutate({ rerank_enabled: e.target.checked })}
          className={CHECKBOX}
        />
      </SettingRow>
    </SettingsSection>
  )
}

const CHECKBOX = "mt-0.5 size-4 shrink-0 accent-action"

/** One block of the drawer: a title, an optional one-line hint, an optional control at the right. */
function SettingsSection({
  title,
  hint,
  action,
  children,
}: {
  title: string
  hint?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-3 py-5">
      <div className="flex flex-col gap-1">
        <div className="flex min-h-7 items-center justify-between gap-2">
          <h3 className="text-title font-semibold text-ink-1">{title}</h3>
          {action}
        </div>
        {hint && <p className="text-caption text-ink-2">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

/** A labelled setting with its control at the right; the whole row is the label. */
function SettingRow({ label, help, children }: { label: string; help: string; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <div className="flex flex-col gap-0.5">
        <span className="text-ui font-medium text-ink-1">{label}</span>
        <span className="text-caption text-ink-2">{help}</span>
      </div>
      {children}
    </label>
  )
}

type StudySettings = components["schemas"]["StudySettings"]
type StudySettingsPatch = components["schemas"]["StudySettingsPatch"]

const NEW_CARD_CHOICES = [5, 10, 20, 30, 50]
const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7]

function StudyControl() {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: ["study-settings"],
    queryFn: () => apiGet<StudySettings>("/settings/study"),
    staleTime: 60_000,
  })
  const mutation = useMutation({
    mutationFn: (updates: StudySettingsPatch) => apiPatch<StudySettings>("/settings/study", updates),
    onSuccess: (fresh) => {
      queryClient.setQueryData(["study-settings"], fresh)
      void queryClient.invalidateQueries({ queryKey: ["study-due-count"] })
    },
    onError: () => toast.error("Could not update study settings"),
  })
  const current = data?.new_cards_per_day
  const choices = current !== undefined && !NEW_CARD_CHOICES.includes(current)
    ? [...NEW_CARD_CHOICES, current].sort((a, b) => a - b)
    : NEW_CARD_CHOICES
  return (
    <SettingsSection title="Study">
      <SettingRow
        label="New cards per day"
        help="How many unseen cards today's session introduces. Every new card brings reviews for weeks after, so this sets tomorrow's load. Studying one book or chapter is not capped."
      >
        <Select
          value={current ?? ""}
          disabled={!data || mutation.isPending}
          onChange={(e) => mutation.mutate({ new_cards_per_day: Number(e.target.value) })}
          className="w-20 shrink-0"
        >
          {choices.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </Select>
      </SettingRow>
      <SettingRow
        label="Study days per week"
        help="Your goal. Study counts the days you studied in the last seven against it."
      >
        <Select
          value={data?.days_per_week ?? ""}
          disabled={!data || mutation.isPending}
          onChange={(e) => mutation.mutate({ days_per_week: Number(e.target.value) })}
          className="w-20 shrink-0"
        >
          {WEEK_DAYS.map((n) => (
            <option key={n} value={n}>{n}</option>
          ))}
        </Select>
      </SettingRow>
    </SettingsSection>
  )
}

interface BackgroundSettings {
  chapter_backfill: boolean
  quiet_background: boolean
}

const BACKGROUND_ROWS: { key: keyof BackgroundSettings; label: string; help: string }[] = [
  {
    key: "quiet_background",
    label: "Quiet background work",
    help:
      "Work nobody is waiting on (figures, summaries, chapter questions) rests between steps, " +
      "keeping the machine cooler and quieter. It finishes about twice as late.",
  },
  {
    key: "chapter_backfill",
    label: "Write chapter questions ahead",
    help:
      "Write questions for the chapters of books you are reading while the machine is free. " +
      "Off: only a new book's first chapters get questions.",
  },
]

function BackgroundControl() {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    queryKey: ["background-settings"],
    queryFn: () => apiGet<BackgroundSettings>("/settings/background"),
    staleTime: 60_000,
  })
  const mutation = useMutation({
    mutationFn: (updates: Partial<BackgroundSettings>): Promise<BackgroundSettings> =>
      apiPatch("/settings/background", updates),
    onSuccess: (fresh) => queryClient.setQueryData(["background-settings"], fresh),
    onError: () => toast.error("Could not update background settings"),
  })
  return (
    <SettingsSection title="Background work">
      {BACKGROUND_ROWS.map((row) => (
        <SettingRow key={row.key} label={row.label} help={row.help}>
          <input
            type="checkbox"
            checked={data?.[row.key] ?? true}
            disabled={!data || mutation.isPending}
            onChange={(e) => mutation.mutate({ [row.key]: e.target.checked })}
            className={CHECKBOX}
          />
        </SettingRow>
      ))}
    </SettingsSection>
  )
}

// Light / dark / follow-OS. Persists via lib/theme; the pre-paint script in index.html applies
// the choice before React mounts.
const THEME_OPTIONS: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
]

function ThemeControl() {
  const [theme, setThemeState] = useState<Theme>(() => getTheme())
  return (
    <SegmentedControl
      label="Theme"
      value={theme}
      options={THEME_OPTIONS.map(({ value, label, icon: Icon }) => ({
        value,
        label: (
          <>
            <Icon aria-hidden />
            {label}
          </>
        ),
      }))}
      onChange={(value) => {
        setTheme(value)
        setThemeState(value)
      }}
      className="w-full"
    />
  )
}

// SettingsDrawer

interface SettingsDrawerProps {
  open: boolean
  onClose: () => void
}

function SettingsDrawer({ open, onClose }: SettingsDrawerProps) {
  const queryClient = useQueryClient()
  const reviewRemindersEnabled = useAppStore((s) => s.reviewRemindersEnabled)
  const setReviewRemindersEnabled = useAppStore((s) => s.setReviewRemindersEnabled)
  const { data: llm } = useQuery({
    queryKey: ["llm-settings"],
    queryFn: fetchLLMSettings,
    staleTime: 30_000,
    refetchInterval: 30_000,
  })
  const { data: residency } = useQuery({
    queryKey: ["settings-models"],
    queryFn: fetchModelResidency,
    staleTime: 30_000,
    refetchInterval: 30_000,
  })
  const { data: storage, refetch: refetchStorage } = useQuery({
    queryKey: ["storage"],
    queryFn: fetchStorage,
    enabled: open,
  })

  // Manual concept-layer rebuild (the UI's "make concepts"): a background job we poll while it runs.
  const [confirmingRegen, setConfirmingRegen] = useState(false)
  const { data: regen } = useQuery({
    queryKey: ["concept-regen-status"],
    queryFn: fetchRegenStatus,
    enabled: open,
    refetchInterval: (query) =>
      query.state.data?.status === "running" ? 3000 : false,
  })
  const startRegen = useMutation({
    mutationFn: () => apiPost("/concepts/regenerate"),
    onSuccess: () => {
      setConfirmingRegen(false)
      void queryClient.invalidateQueries({ queryKey: ["concept-regen-status"] })
    },
    onError: () => toast.error("Couldn't start the rebuild — is the backend running?"),
  })

  const [localMode, setLocalMode] = useState<"private" | "cloud" | "hybrid">("private")
  const [localProvider, setLocalProvider] = useState<CloudProvider>("openai")
  const [localModel, setLocalModel] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [isSaving, setIsSaving] = useState(false)

  const isCloudMode = localMode === "cloud" || localMode === "hybrid"

  const [pullModel, setPullModel] = useState("")
  const [pullLines, setPullLines] = useState<string[]>([])
  const [isPulling, setIsPulling] = useState(false)
  const pullScrollRef = useRef<HTMLDivElement>(null)

  // Reset from the saved choice only when it changes, not on every refetch:
  // saving a key refetches, and resetting then dropped a provider picked but not saved.
  const savedChoice = llm ? `${llm.mode}|${llm.provider}|${llm.model}` : null
  const [syncedChoice, setSyncedChoice] = useState<string | null>(null)
  if (llm && savedChoice !== syncedChoice) {
    setSyncedChoice(savedChoice)
    setLocalMode(llm.mode)
    setLocalProvider(llm.provider as CloudProvider)
    setLocalModel(llm.model)
  }

  const providerLabel = providerSetup(localProvider)?.label ?? localProvider
  const preview = pendingRouting(llm, { mode: localMode, provider: localProvider, model: localModel })
  const blocker = saveBlocker({
    mode: localMode,
    providerLabel,
    hasKey: hasKeyFor(localProvider, llm),
    pendingKey: apiKey.trim() !== "",
    model: localModel,
  })

  async function handleSave() {
    setIsSaving(true)
    try {
      // A key pasted but not checked yet goes through the same check as "Save key".
      if (isCloudMode && apiKey.trim()) {
        const check = await saveProviderKey(localProvider, apiKey.trim())
        if (!check.saved) {
          toast.error(check.message)
          return
        }
        setApiKey("")
      }
      await patchLLMSettings(
        isCloudMode
          ? { mode: localMode, provider: localProvider, model: localModel }
          : { mode: localMode },
      )
      toast.success("Settings saved")
      invalidateKeyedQueries(queryClient)
    } catch {
      toast.error("Failed to save settings")
    } finally {
      setIsSaving(false)
    }
  }

  async function handlePull() {
    const model = pullModel.trim()
    if (!model || isPulling) return
    setIsPulling(true)
    setPullLines([])

    try {
      const res = await apiFetch("/settings/ollama/pull", {
        method: "POST",
        body: { model },
      })
      if (!res.ok || !res.body) throw new Error("Pull request failed")

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue
          const text = line.slice(6)
          if (text === "done") {
            toast.success(`Pulled ${model}`)
            void refreshModelState(queryClient)
          } else if (text) {
            setPullLines((prev) => [...prev, text])
            setTimeout(() => {
              pullScrollRef.current?.scrollTo({ top: pullScrollRef.current.scrollHeight })
            }, 0)
          }
        }
      }
    } catch {
      toast.error("Pull failed")
    } finally {
      setIsPulling(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      {/* 576px: the component catalogue carries a description, size, licence and an action per
          row, which wrapped to four lines each at 400px. */}
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-hairline px-5 py-4">
          <SheetTitle>Settings</SheetTitle>
          <SheetDescription className="sr-only">Appearance, models, storage, study and devices.</SheetDescription>
        </SheetHeader>

        <div className="flex-1 divide-y divide-hairline overflow-y-auto px-5">
          <SettingsSection title="Appearance">
            <ThemeControl />
          </SettingsSection>

          <SettingsSection title="Where models run" hint={ALWAYS_LOCAL}>
            <div role="radiogroup" aria-label="Where models run" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {ENGINE_MODES.map((mode) => (
                <label
                  key={mode.id}
                  className={cn(
                    "flex cursor-pointer flex-col gap-1.5 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus",
                    localMode === mode.id
                      ? "border-action ring-1 ring-inset ring-action"
                      : "border-hairline hover:border-line-strong",
                  )}
                >
                  <input
                    type="radio"
                    name="llmMode"
                    value={mode.id}
                    checked={localMode === mode.id}
                    onChange={() => setLocalMode(mode.id)}
                    className="sr-only"
                  />
                  <span className="text-ui font-semibold text-ink-1">{mode.label}</span>
                  {mode.recommendation && (
                    <span className="text-caption font-medium text-brand">{mode.recommendation}</span>
                  )}
                  <span className="text-caption text-ink-2">{mode.summary}</span>
                </label>
              ))}
            </div>

            <p className="text-caption text-ink-2">
              Sends: {engineMode(localMode).sends}
              {localMode !== "private" && " Uses your provider's quota and is billed by them."}
            </p>

            {isCloudMode && (
              <CloudProviderSettings
                llm={llm}
                provider={localProvider}
                onProviderChange={setLocalProvider}
                model={localModel}
                onModelChange={setLocalModel}
                apiKey={apiKey}
                onApiKeyChange={setApiKey}
                enabled={open}
              />
            )}

            <div className="flex flex-col gap-1.5">
              <Button
                variant="primary"
                size="md"
                onClick={() => void handleSave()}
                disabled={isSaving || blocker !== null}
                className="w-full"
              >
                {isSaving ? "Saving..." : `Save ${engineMode(localMode).label}${isCloudMode ? ` with ${providerLabel}` : ""}`}
              </Button>
              {blocker && <p className="text-center text-caption text-ink-2">{blocker}</p>}
            </div>

            {(localMode === "private" || localMode === "hybrid") && (
              <div className="flex flex-col gap-2 border-t border-hairline pt-4">
                <span className="text-ui font-medium text-ink-1">Download a local model</span>
                <p className="text-caption text-ink-2">
                  {localMode === "hybrid"
                    ? "Summaries, tags and titles run on this machine in Hybrid. "
                    : ""}
                  Pull any model from the Ollama library by name.
                </p>
                <div className="flex gap-2">
                  <Input
                    value={pullModel}
                    onChange={(e) => setPullModel(e.target.value)}
                    aria-label="Ollama model name"
                    className="flex-1"
                  />
                  <Button onClick={() => void handlePull()} disabled={!pullModel.trim() || isPulling} size="md">
                    {isPulling ? "Pulling..." : "Pull"}
                  </Button>
                </div>
                {pullLines.length > 0 && (
                  <div
                    ref={pullScrollRef}
                    className="h-24 overflow-auto rounded-md border border-hairline bg-sunken p-2 font-mono text-caption text-ink-2"
                  >
                    {pullLines.map((l, i) => (
                      <div key={i}>{l}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </SettingsSection>

          {/* Read from the router, never written here: prose about routing drifts from routing.
              An unsaved choice is resolved by the same router. */}
          <SettingsSection
            title="Which model does what"
            action={preview ? <Badge variant="caution">Not saved</Badge> : null}
            hint={
              preview
                ? `What ${engineMode(localMode).label}${isCloudMode ? ` with ${providerLabel}` : ""} will do once saved. Until then your saved ${engineMode(llm?.mode).label} settings keep running.`
                : "Your saved settings, job by job."
            }
          >
            <RoutingTable preview={preview} />
          </SettingsSection>

          <SettingsSection
            title="Local models & components"
            hint="The models that run on this machine, and what to install. Downloads run in the background and can be removed again here."
          >
            <ModelsAndComponents
              llm={llm}
              narrowedDefaults={
                residency?.narrowed_defaults as
                  | Partial<Record<"chat" | "vision", ModelDrift>>
                  | undefined
              }
              onSave={async (updates) => {
                await patchLLMSettings(updates)
                await refreshModelState(queryClient)
              }}
            />
          </SettingsSection>

          <SettingsSection title="Report an issue" hint="The details a maintainer needs to reproduce a problem.">
            <ReportIssue />
          </SettingsSection>

          <SettingsSection
            title="Storage"
            action={
              <Button variant="ghost" onClick={() => void refetchStorage()}>
                Refresh
              </Button>
            }
          >
            {storage ? (
              <div className="flex flex-col gap-2">
                <p className="break-all font-mono text-caption text-ink-2">{storage.data_dir}</p>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ["raw", storage.raw_mb],
                      ["vectors", storage.vectors_mb],
                      ["models", storage.models_mb],
                    ] as [string, number][]
                  ).map(([label, mb]) => (
                    <div key={label} className="rounded-md border border-hairline p-2 text-center">
                      <p className="text-title font-semibold tabular-nums text-ink-1">{mb}</p>
                      <p className="text-caption text-ink-2">{label} MB</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <Skeleton className="h-16 w-full" />
            )}
          </SettingsSection>

          {/* The UI's "make concepts": a background job polled while it runs. */}
          <SettingsSection
            title="Knowledge concepts"
            hint="Re-analyze your whole library to refresh the concept layer behind grounded answers and mastery. Takes a few minutes and needs Ollama running. Concept-level progress is recomputed; your flashcard review schedule is unaffected."
          >
            {regen?.status === "running" ? (
              <div className="flex items-center gap-2 text-ui text-ink-2">
                <Loader2 aria-hidden className="size-4 animate-spin" />
                Rebuilding concepts. This can take a few minutes.
              </div>
            ) : confirmingRegen ? (
              <div className="flex items-center gap-2">
                <Button variant="primary" onClick={() => startRegen.mutate()} disabled={startRegen.isPending}>
                  Confirm rebuild
                </Button>
                <Button onClick={() => setConfirmingRegen(false)}>Cancel</Button>
              </div>
            ) : (
              <Button onClick={() => setConfirmingRegen(true)} className="self-start">
                <RefreshCw aria-hidden />
                Rebuild concepts
              </Button>
            )}

            {regen?.status === "done" && !confirmingRegen && (
              <p className="text-caption text-positive-fg">Done: rebuilt {regen.concepts ?? 0} concepts.</p>
            )}
            {regen?.status === "error" && !confirmingRegen && (
              <p className="text-caption text-negative-fg">Rebuild failed: {regen.error}</p>
            )}
          </SettingsSection>

          <RetrievalControl />
          <StudyControl />
          <BackgroundControl />

          <div className="py-5">
            <TranscriptVocabularySettings />
          </div>

          <SettingsSection title="Spaces">
            <LibraryManager />
          </SettingsSection>

          <SettingsSection title="Devices">
            <DevicesSettings />
          </SettingsSection>

          <SettingsSection title="Connectors">
            <ConnectorSettings />
          </SettingsSection>

          <SettingsSection title="Notifications">
            <SettingRow
              label="Review reminders"
              help="Show a desktop notification when cards are due (at most once every 4 hours)."
            >
              <input
                type="checkbox"
                checked={reviewRemindersEnabled}
                onChange={(e) => setReviewRemindersEnabled(e.target.checked)}
                className={CHECKBOX}
              />
            </SettingRow>
            {/* Only when it matters: a blocked permission is no news while reminders are off. */}
            {reviewRemindersEnabled &&
              typeof Notification !== "undefined" &&
              Notification.permission === "denied" && (
                <Notice tone="caution">
                  Notifications are blocked by your browser. Enable them in browser settings to receive reminders.
                </Notice>
              )}
          </SettingsSection>
        </div>
      </SheetContent>
    </Sheet>
  )
}

// LLMModeBadge — shown in sidebar footer. Reads the saved setting like every
// other view; nothing copies the mode into client state.

interface LLMModeBadgeProps {
  onClick: () => void
}

export function LLMModeBadge({ onClick }: LLMModeBadgeProps) {
  const { data } = useQuery({
    queryKey: ["llm-settings"],
    queryFn: fetchLLMSettings,
    staleTime: 30_000,
    refetchInterval: 30_000,
  })

  const mode = data?.mode ?? "private"
  const modeLabel = engineMode(mode).label
  const ollamaDown = mode === "private" && data?.processing_mode === "unavailable"
  const dotColor =
    ollamaDown ? "bg-negative" : mode === "cloud" ? "bg-info" : mode === "hybrid" ? "bg-chart-5" : "bg-positive"
  const label = ollamaDown
    ? `${modeLabel} (local model unavailable)`
    : mode === "private"
      ? modeLabel
      : `${modeLabel}: ${data?.model ?? ""}`

  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={`Settings. ${label}`}
      className="relative flex size-10 items-center justify-center rounded-md text-ink-2 transition-colors hover:bg-hover hover:text-ink-1"
    >
      <Settings aria-hidden className="size-5" />
      <span className={cn("absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-rail", dotColor)} />
    </button>
  )
}

export { SettingsDrawer }
