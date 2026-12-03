import { Check, Copy, Loader2, RefreshCw } from "lucide-react"
import { useEffect, useState } from "react"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { apiFetch, apiGet } from "@/lib/apiClient"
import { modelUnavailableMessage } from "@/lib/engineModes"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"

const FOOT_ACTION = "h-7 gap-1.5 px-2 text-caption [&_svg]:size-3"

import { ConversationNotes } from "./ConversationNotes"
import { ReferencesPanel } from "./ReferencesPanel"
import { TagsPanel } from "./TagsPanel"
import { CONVERSATION_TAB, SUMMARY_TABS, type SummaryMode, type SummaryTabDef } from "./types"

type SummaryMap = Partial<Record<SummaryMode, string>>
type StreamingMap = Partial<Record<SummaryMode, boolean>>

type PanelTab = SummaryMode | "references" | "tags"

interface SummaryPanelProps {
  documentId: string
  /** The document's shape. Absent on rows nothing has classified. */
  form?: string | null
}

export function SummaryPanel({ documentId, form }: SummaryPanelProps) {
  // Gated on form: a recorded talk is the same speaker-turn content as a meeting (#104).
  const isDialogue = form === "dialogue"
  const summaryTabs: SummaryTabDef[] = isDialogue
    ? [...SUMMARY_TABS, CONVERSATION_TAB]
    : SUMMARY_TABS
  const allTabs = [
    ...summaryTabs.map((t) => ({ mode: t.mode as PanelTab, label: t.label })),
    { mode: "references" as PanelTab, label: "References" },
    { mode: "tags" as PanelTab, label: "Tags" },
  ]

  const [activeTab, setActiveTab] = useState<PanelTab>(summaryTabs[0]?.mode as PanelTab)
  const [summaries, setSummaries] = useState<SummaryMap>({})
  const [streaming, setStreaming] = useState<StreamingMap>({})
  const [summaryError, setSummaryError] = useState<string | null>(null)
  const [cacheLoading, setCacheLoading] = useState(true)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function loadCached() {
      try {
        const data = await apiGet<{
          summaries: Record<string, { id: string; content: string }>
        }>(`/summarize/${documentId}/cached`)
        if (cancelled) return
        const loaded: SummaryMap = {}
        for (const [mode, s] of Object.entries(data.summaries)) {
          loaded[mode as SummaryMode] = s.content
        }
        setSummaries(loaded)
      } catch {
        // cache unavailable -- user can still generate manually
      } finally {
        if (!cancelled) setCacheLoading(false)
      }
    }
    void loadCached()
    return () => { cancelled = true }
  }, [documentId])

  async function generateSummary(mode: SummaryMode, forceRefresh = false) {
    setSummaryError(null)

    if (!forceRefresh) {
      try {
        const cacheData = await apiGet<{
          summaries: Record<string, { id: string; content: string }>
        }>(`/summarize/${documentId}/cached`)
        if (cacheData.summaries[mode]) {
          setSummaries((s) => ({ ...s, [mode]: cacheData.summaries[mode].content }))
          return
        }
      } catch {
        // cache check failed -- fall through to streaming
      }
    }

    const previous = summaries[mode]
    setStreaming((s) => ({ ...s, [mode]: true }))
    setSummaries((s) => ({ ...s, [mode]: "" }))
    try {
      const res = await apiFetch(`/summarize/${documentId}`, {
        method: "POST",
        body: { mode, model: null, force_refresh: forceRefresh },
      })
      if (!res.ok || !res.body) throw new Error("Summarization failed")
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
          if (line.startsWith("data: ")) {
            try {
              const payload = JSON.parse(line.slice(6)) as Record<string, unknown>
              if (typeof payload["token"] === "string") {
                setSummaries((s) => ({ ...s, [mode]: (s[mode] ?? "") + payload["token"] }))
              }
              if (payload["error"] === "llm_unavailable") {
                setSummaryError(
                  modelUnavailableMessage(
                    typeof payload["message"] === "string" ? payload["message"] : null,
                  ),
                )
              }
              // The server kept the stored summary, so the panel shows it again.
              if (payload["error"] === "malformed_summary") {
                setSummaries((s) => ({ ...s, [mode]: previous ?? "" }))
                setSummaryError(typeof payload["message"] === "string" ? payload["message"] : null)
              }
              if (payload["done"] === true) {
                setStreaming((s) => ({ ...s, [mode]: false }))
              }
            } catch {
              // skip malformed SSE event
            }
          }
        }
      }
    } catch {
      setStreaming((s) => ({ ...s, [mode]: false }))
      setSummaryError(modelUnavailableMessage(null))
    }
  }

  const isSidePanel = activeTab === "references" || activeTab === "tags"
  const currentSummary = !isSidePanel ? summaries[activeTab as SummaryMode] : undefined
  const isStreaming = !isSidePanel ? (streaming[activeTab as SummaryMode] ?? false) : false

  return (
    <div className="flex h-full flex-col">
      <SegmentedControl
        label="Insight"
        value={activeTab}
        onChange={setActiveTab}
        options={allTabs.map((tab) => ({ value: tab.mode, label: tab.label }))}
        className="mb-4 flex w-full"
      />

      <div className="flex-1 overflow-auto">
        {summaryError && activeTab !== "references" && (
          <Notice className="mb-3 text-caption">{summaryError}</Notice>
        )}
        {activeTab === "references" ? (
          <ReferencesPanel documentId={documentId} />
        ) : activeTab === "tags" ? (
          <TagsPanel documentId={documentId} />
        ) : cacheLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" />
            Loading...
          </div>
        ) : isStreaming && !currentSummary ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={14} className="animate-spin" />
            Summarizing...
          </div>
        ) : currentSummary ? (
          <div className="space-y-2">
            <div>
              {activeTab === "conversation" && !isStreaming ? (
                <ConversationNotes content={currentSummary} />
              ) : (
                <MarkdownRenderer>{currentSummary}</MarkdownRenderer>
              )}
              {isStreaming && <span className="animate-pulse text-foreground">▍</span>}
            </div>
            {!isStreaming && (
              <div className="flex items-center gap-3 pt-2">
                <Button
                  variant="ghost"
                  title="Copy summary to clipboard"
                  onClick={() => {
                    if (!currentSummary) return
                    void navigator.clipboard.writeText(currentSummary)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 2000)
                  }}
                  className={FOOT_ACTION}
                >
                  {copied ? <Check aria-hidden className="text-positive" /> : <Copy aria-hidden />}
                  {copied ? "Copied" : "Copy"}
                </Button>
                <Button
                  variant="ghost"
                  title="Regenerate summary (uses LLM -- may take a moment)"
                  onClick={() => void generateSummary(activeTab as SummaryMode, true)}
                  className={FOOT_ACTION}
                >
                  <RefreshCw aria-hidden />
                  Regenerate
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-body text-ink-2">No summary yet.</p>
            <Button variant="primary" size="md" onClick={() => void generateSummary(activeTab as SummaryMode)} className="self-start">
              Generate Summary
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
