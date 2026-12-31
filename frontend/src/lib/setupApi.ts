// setupApi — /setup/* : startup progress, installable components, capabilities

import type { QueryClient } from "@tanstack/react-query"

import { apiDelete, apiFetch, apiGet, apiPost } from "@/lib/apiClient"

export type PhaseState =
  | "pending"
  | "downloading"
  | "loading"
  | "ready"
  | "failed"
  /** Not installed yet, and there is an action for it. Not an error. */
  | "missing"
  | "skipped"
  /** This computer cannot run it; `detail` says why. Not an error. */
  | "unavailable"

export interface StartupPhase {
  key: string
  label: string
  required: boolean
  state: PhaseState
  detail: string
  completed_bytes: number
  total_bytes: number
  percent: number | null
}

export interface StartupStatus {
  status: "starting" | "provisioning" | "ready" | "degraded"
  /** Everything required is in place. */
  ready: boolean
  /** The library opens and browsing works; model-backed features may not. */
  usable: boolean
  /** Whether the user should be held on the setup screen. Optional downloads never block. */
  blocking: boolean
  failed: string[]
  /** Phase keys that are simply not installed yet. */
  missing: string[]
  /** The model hub was unreachable. Reported, not inferred from message text. */
  offline: boolean
  elapsed_seconds: number
  phases: StartupPhase[]
  version: string
}

export interface Component {
  id: string
  label: string
  description: string
  kind: "ollama_model" | "python_extra" | "tool" | "engine_runner" | "hf_model"
  ref: string
  size_bytes: number
  licence: string
  default: boolean
  enables: string[]
  installed: boolean
  /** False where this computer cannot run it; `advice` says why. */
  offered: boolean
  /** Luminary's suggestion for this computer. The user decides. */
  recommended: boolean
  advice: string
  /** False for a tool Luminary cannot fetch; `advice` says how to add it. */
  installable: boolean
  /** The chat model only: every model this computer can hold, with its trade-off. */
  choices?: ChatModelChoice[]
  /** Speech to text only: the Whisper models dictation can use. */
  dictation_choices?: DictationModelChoice[]
  /** Answer ranking only: the rerankers search can use. */
  rerank_choices?: RerankModelChoice[]
}

export interface RerankModelChoice {
  model: "standard" | "accurate"
  repo_id: string
  size_bytes: number
  trade_off: string
  recommended: boolean
  selected: boolean
  installed: boolean
}

export interface DictationModelChoice {
  model: string
  size_bytes: number
  trade_off: string
  recommended: boolean
  selected: boolean
  installed: boolean
}

export interface ChatModelChoice {
  model: string
  size_bytes: number
  reads_figures: boolean
  recommended: boolean
  selected: boolean
  installed: boolean
  trade_off: string
}

export interface Capability {
  available: boolean
  /** Component ids that would enable it. */
  requires: string[]
}

export type CapabilityKey =
  | "audio_ingest"
  | "dictation"
  | "video_ingest"
  | "web_ingest"
  | "vision"
  | "chat"

export type Capabilities = Record<CapabilityKey, Capability>

/** One problem report for the whole setup screen: every failed step with its reason.
 *  A link per step produced five near-identical reports from one cause. Capped at
 *  what `POST /setup/report/open` accepts. */
export function failureSummary(phases: StartupPhase[]): string {
  return phases
    .filter((p) => p.state === "failed")
    .map((p) => `${p.label}: ${p.detail || "failed"}`)
    .join("\n")
    .slice(0, 2000)
}

export function fetchStartupStatus(): Promise<StartupStatus> {
  return apiGet<StartupStatus>("/setup/status")
}

export async function fetchComponents(): Promise<Component[]> {
  const data = await apiGet<{ components: Component[] }>("/setup/components")
  return data.components
}

export function fetchCapabilities(): Promise<Capabilities> {
  return apiGet<Capabilities>("/setup/capabilities")
}

/** Re-run whatever failed at startup. Without it a transient network problem
 *  leaves the install degraded until the app is restarted. */
export function retrySetup(): Promise<{ retried: string[] }> {
  return apiPost<{ retried: string[] }>("/setup/retry")
}

export function uninstallComponent(id: string): Promise<{ removed: string }> {
  return apiDelete<{ removed: string }>(`/setup/components/${id}`)
}

export interface InstallProgress {
  state: PhaseState
  detail?: string
  completed_bytes?: number
  total_bytes?: number
}

/**
 * Install a component, calling `onProgress` as it streams.
 *
 * Server-sent events rather than JSON: this reports byte counts over
 * minutes, and a download of several gigabytes has to show movement.
 */
export async function installComponent(
  id: string,
  onProgress: (event: InstallProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  await streamInstall(`/setup/components/${id}/install`, onProgress, signal)
}

/** POST `path` and report each server-sent install event; a connector install streams the same. */
export async function streamInstall(
  path: string,
  onProgress: (event: InstallProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const resp = await apiFetch(path, {
    method: "POST",
    signal,
  })
  if (!resp.ok || !resp.body) {
    throw new Error(`install failed (${resp.status})`)
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const frames = buffer.split("\n\n")
    buffer = frames.pop() ?? ""
    for (const frame of frames) {
      const line = frame.trim()
      if (!line.startsWith("data:")) continue
      try {
        onProgress(JSON.parse(line.slice(5).trim()) as InstallProgress)
      } catch {
        // A malformed frame must not abort a multi-gigabyte download.
      }
    }
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 MB"
  const gb = bytes / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 0 : 1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/**
 * Install one component and throw if the stream reports a failure.
 *
 * `installComponent` throws only on an HTTP error; a failure arrives as an event and the
 * stream still ends cleanly, so a caller that switches a model afterwards must check.
 */
export async function installOrThrow(
  id: string,
  onProgress: (event: InstallProgress) => void,
): Promise<void> {
  let failure: string | null = null
  await installComponent(id, (event) => {
    if (event.state === "failed") failure = event.detail ?? "Install failed"
    else onProgress(event)
  })
  if (failure) throw new Error(failure)
}

/**
 * Refresh everything that names or depends on the installed models.
 *
 * An install changes what Ask's Auto, the model banner, Settings and the setup screen
 * show, so they refresh together.
 */
export async function refreshModelState(queryClient: QueryClient): Promise<void> {
  await Promise.all(
    [["setup"], ["llm-settings"], ["host-support"], ["settings-models"], ["llm-routing"]].map(
      (queryKey) => queryClient.invalidateQueries({ queryKey }),
    ),
  )
}
