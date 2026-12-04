// Dev Tools (/admin, not in the main nav): Monitoring's sections plus model usage and the
// active model. Each section fetches on its own, so one failed endpoint degrades one section (I-10).

import { useState } from "react"
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, XAxis, YAxis } from "recharts"

import { CHART_GRID, CHART_TICK, ChartTooltip, chartColor } from "@/components/ui/chart-tooltip"
import { SectionHeading } from "@/components/ui/heading"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet } from "@/lib/apiClient"
import { effectiveDefaultModel } from "@/lib/chatSettingsUtils"
import type { components } from "@/types/api"

import { TracesCard } from "./Monitoring/Charts"
import { MasteryPanel } from "./Monitoring/MasteryPanel"
import {
  EmptyState,
  IngestionList,
  MetricCardSkeleton,
  SectionErrorCard,
  SectionSkeleton,
  SpanTable,
  StatCard,
  StatusPill,
  TraceDetailPanel,
  phoenixPill,
} from "./Monitoring/SharedUI"
import { fetchDocuments, fetchOverview, fetchPhoenixUrl, fetchTraces } from "./Monitoring/api"
import type { Document, MonitoringOverview, PhoenixUrl, TraceItem, TracesResponse } from "./Monitoring/types"
import { useSection } from "./Monitoring/useSection"

type ModelUsageItem = components["schemas"]["ModelUsageItem"]

// GET /settings/llm, with the fields effectiveDefaultModel reads; Monitoring's type is narrower.
interface AdminLLMSettings {
  processing_mode: string
  active_model: string
  available_local_models: string[]
  ollama_reachable: boolean
  mode: string
  provider: string
  model: string
}

const fetchModelUsage = (): Promise<ModelUsageItem[]> => apiGet<ModelUsageItem[]>("/monitoring/model-usage")
const fetchAdminLLMSettings = (): Promise<AdminLLMSettings> => apiGet<AdminLLMSettings>("/settings/llm")

function buildPieData(modelUsage: ModelUsageItem[]) {
  const local = modelUsage.filter((m) => m.model.startsWith("ollama/")).reduce((s, m) => s + m.call_count, 0)
  const cloud = modelUsage.filter((m) => !m.model.startsWith("ollama/")).reduce((s, m) => s + m.call_count, 0)
  return [
    { name: "Local (Ollama)", value: local },
    { name: "Cloud", value: cloud },
  ].filter((d) => d.value > 0)
}

function ModelUsageSection({ modelUsage }: { modelUsage: ModelUsageItem[] }) {
  if (modelUsage.length === 0) return <EmptyState message="No QA calls recorded yet." />
  const pieData = buildPieData(modelUsage)
  const pieTotal = pieData.reduce((s, d) => s + d.value, 0)
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="flex flex-col gap-2">
        <span className="lum-eyebrow">Local vs cloud</span>
        {pieData.length > 0 ? (
          <div className="flex items-center gap-4">
            <ResponsiveContainer width={160} height={160}>
              <PieChart>
                <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={70}>
                  {pieData.map((_, i) => (
                    <Cell key={i} fill={chartColor(i + 1)} />
                  ))}
                </Pie>
                <ChartTooltip />
              </PieChart>
            </ResponsiveContainer>
            {/* A legend beside the pie: outside labels ran off a phone screen. */}
            <ul className="flex flex-col gap-1.5 text-ui">
              {pieData.map((d, i) => (
                <li key={d.name} className="flex items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: chartColor(i + 1) }} />
                  <span className="text-ink-1">{d.name}</span>
                  <span className="tabular-nums text-ink-2">{Math.round((d.value / pieTotal) * 100)}%</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <EmptyState message="No calls recorded." />
        )}
      </div>
      <div className="flex flex-col gap-2">
        <span className="lum-eyebrow">Calls by model</span>
        <ResponsiveContainer width="100%" height={180}>
          <BarChart data={modelUsage} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid {...CHART_GRID} vertical={false} />
            <XAxis dataKey="model" tick={CHART_TICK} />
            <YAxis allowDecimals={false} width={44} tick={CHART_TICK} />
            <ChartTooltip />
            <Bar dataKey="call_count" name="Calls" fill={chartColor(1)} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function ModelCard({ model }: { model: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-hairline bg-raised p-3">
      <span className="truncate text-ui font-semibold text-ink-1" title={model}>
        {model}
      </span>
      <span className="text-caption text-ink-2">Active model</span>
    </div>
  )
}

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "mastery", label: "Mastery" },
] as const

type Tab = (typeof TABS)[number]["value"]

export default function Admin() {
  const [activeTab, setActiveTab] = useState<Tab>("overview")
  const overview = useSection<MonitoringOverview | null>("System Status", fetchOverview, null)
  const traces = useSection<TracesResponse>("Recent Traces", fetchTraces, { traces: [] })
  const modelUsage = useSection<ModelUsageItem[]>("Model Usage", fetchModelUsage, [])
  const llm = useSection<AdminLLMSettings | null>("LLM Settings", fetchAdminLLMSettings, null)
  const docs = useSection<Document[]>("Ingestion Queue", fetchDocuments, [])
  const phoenix = useSection<PhoenixUrl | null>("Phoenix URL", fetchPhoenixUrl, null, 30_000)
  const [selectedTrace, setSelectedTrace] = useState<TraceItem | null>(null)

  // processing_mode is the engine mode, so "local" read Ollama as down in Hybrid and Cloud; and
  // active_model is "" there, which `??` passed through as a blank badge.
  const activeModel = (llm.data && effectiveDefaultModel(llm.data)) || overview.data?.llm_status || "—"
  const ingestingDocs = docs.data.filter((d) => d.stage !== "complete")

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-5 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-h2 font-semibold text-ink-1">Dev Tools</h1>
        <SegmentedControl label="Dev tools view" value={activeTab} options={[...TABS]} onChange={setActiveTab} />
      </div>

      {activeTab === "mastery" && <MasteryPanel documents={docs.data} />}

      {activeTab === "overview" && (
        <>
          <section className="flex flex-col gap-3">
            <SectionHeading title="Traces" />
            {phoenix.loading ? (
              <Skeleton className="h-16 w-full rounded-lg" />
            ) : phoenix.error ? (
              <SectionErrorCard name="Phoenix status" />
            ) : (
              <TracesCard phoenix={phoenix.data} />
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeading title="System status" />
            {overview.loading || llm.loading ? (
              <MetricCardSkeleton />
            ) : overview.error && llm.error ? (
              <SectionErrorCard name="System Status" />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                  <StatusPill state={llm.data?.ollama_reachable ? "online" : "offline"} label="Ollama" />
                  <StatusPill state={phoenixPill(overview.data)} label="Phoenix" />
                  <StatusPill state={overview.data?.langfuse_configured ? "online" : "disabled"} label="Langfuse" />
                  <ModelCard model={activeModel} />
                </div>
                {overview.data && (
                  <div className="grid grid-cols-3 gap-2 sm:gap-3">
                    <StatCard value={overview.data.total_documents} label="Documents" />
                    <StatCard value={overview.data.total_chunks} label="Chunks" />
                    <StatCard value={overview.data.qa_calls_today} label="QA calls today" />
                  </div>
                )}
              </>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeading title="Model usage" />
            {modelUsage.loading ? (
              <SectionSkeleton rows={3} />
            ) : modelUsage.error ? (
              <SectionErrorCard name="Model Usage" />
            ) : (
              <ModelUsageSection modelUsage={modelUsage.data} />
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeading title="Ingestion queue" />
            {docs.loading ? (
              <SectionSkeleton rows={2} />
            ) : docs.error ? (
              <SectionErrorCard name="Ingestion Queue" />
            ) : (
              <IngestionList docs={ingestingDocs} />
            )}
          </section>

          <section className="flex flex-col gap-3">
            <SectionHeading title="Recent traces" />
            {traces.loading ? (
              <SectionSkeleton rows={5} />
            ) : traces.error ? (
              <SectionErrorCard name="Recent Traces" />
            ) : (
              <>
                {traces.data.message && <p className="text-ui text-ink-2">{traces.data.message}</p>}
                {traces.data.traces.length === 0 ? (
                  <EmptyState message="No traces available." />
                ) : (
                  <SpanTable traces={traces.data.traces} onSelect={setSelectedTrace} />
                )}
              </>
            )}
          </section>

          {selectedTrace && (
            <TraceDetailPanel
              trace={selectedTrace}
              phoenixUrl={phoenix.data?.enabled ? phoenix.data.url : undefined}
              onClose={() => setSelectedTrace(null)}
            />
          )}
        </>
      )}
    </div>
  )
}
