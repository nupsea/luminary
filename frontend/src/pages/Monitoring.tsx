// Monitoring page shell: hash-persisted tab nav over three panels.
// Each tab fetches its own data via useSection, so a failed endpoint
// degrades one section, never the page (invariant I-10).
// Eval dashboards live on the Quality page (/quality), not here.

import { useEffect, useState } from "react"

import { SegmentedControl } from "@/components/ui/segmented-control"

import { MasteryPanel } from "./Monitoring/MasteryPanel"
import { OverviewTab } from "./Monitoring/OverviewTab"
import { PanelErrorBoundary } from "./Monitoring/SharedUI"
import { TracesTab } from "./Monitoring/TracesTab"
import { fetchDocuments } from "./Monitoring/api"
import type { Document } from "./Monitoring/types"
import { useSection } from "./Monitoring/useSection"

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "traces", label: "Traces" },
  { id: "mastery", label: "Mastery" },
] as const

type TabId = (typeof TABS)[number]["id"]

function MasteryTab() {
  const docs = useSection<Document[]>("Documents", fetchDocuments, [])
  return <MasteryPanel documents={docs.data} />
}

export default function Monitoring() {
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const hash = window.location.hash.replace("#", "") as TabId
    return TABS.some((t) => t.id === hash) ? hash : "overview"
  })

  useEffect(() => {
    window.history.replaceState(null, "", `#${activeTab}`)
  }, [activeTab])

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-5 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* The phone nav already names the page. */}
        <h1 className="text-h2 font-semibold text-ink-1 max-sm:sr-only">Monitoring</h1>
        <SegmentedControl
          label="Monitoring view"
          value={activeTab}
          options={TABS.map((t) => ({ value: t.id, label: t.label }))}
          onChange={setActiveTab}
          className="max-sm:w-full"
        />
      </div>

      {activeTab === "overview" && (
        <PanelErrorBoundary name="Overview">
          <OverviewTab />
        </PanelErrorBoundary>
      )}
      {activeTab === "traces" && (
        <PanelErrorBoundary name="Traces">
          <TracesTab />
        </PanelErrorBoundary>
      )}
      {activeTab === "mastery" && (
        <PanelErrorBoundary name="Mastery">
          <MasteryTab />
        </PanelErrorBoundary>
      )}
    </div>
  )
}
