// Recharts-based visualisations for the Monitoring page:
//   - QAActivityChart: QA calls per day, trailing week
//   - TracesCard:      Phoenix link card

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts"

import { EmptyState } from "./SharedUI"
import type { PhoenixUrl, QADailyCount } from "./types"
import { Button } from "@/components/ui/button"
import { CHART_GRID, CHART_TICK, ChartTooltip, chartColor } from "@/components/ui/chart-tooltip"

export function QAActivityChart({ daily }: { daily: QADailyCount[] }) {
  if (daily.every((d) => d.count === 0)) {
    return <EmptyState message="No QA activity in the last 7 days. Ask a question to populate." />
  }
  const data = daily.map((d) => ({ ...d, label: d.date.slice(5) }))
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid {...CHART_GRID} vertical={false} />
        <XAxis dataKey="label" tick={CHART_TICK} />
        <YAxis allowDecimals={false} tick={CHART_TICK} width={30} />
        <ChartTooltip
          formatter={(v) => [v ?? 0, "QA calls"]}
          labelFormatter={(_, payload) => payload?.[0]?.payload?.date ?? ""}
        />
        <Bar
          dataKey="count"
          name="QA calls"
          fill={chartColor(1)}
          radius={[4, 4, 0, 0]}
          maxBarSize={28}
          isAnimationActive={false}
        />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function TracesCard({ phoenix }: { phoenix: PhoenixUrl | null }) {
  const configured = phoenix?.configured ?? false
  const enabled = phoenix?.enabled ?? false
  const url = phoenix?.url ?? "http://localhost:6006"
  const hint = !configured
    ? "Tracing is off. Set PHOENIX_ENABLED=true in backend/.env and restart the backend; make luminary starts Phoenix beside it."
    : !enabled
      ? "Phoenix is enabled but not responding. make luminary starts it beside the backend (see the [PHOENIX] lines); otherwise run scripts/phoenix.sh."
      : "Collecting traces for every LLM call, retrieval, and ingestion run."
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-raised px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-2">
        <span
          className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${
            enabled ? "bg-positive" : configured ? "bg-caution" : "bg-ink-3"
          }`}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ui font-medium text-ink-1">Arize Phoenix, distributed tracing</span>
          <span className="text-caption text-ink-2">{hint}</span>
        </div>
      </div>
      {/* Only when there is something to open: the hint already says how to turn it on. */}
      {enabled && (
        <Button variant="primary" onClick={() => window.open(url, "_blank")} className="self-start sm:self-auto">
          Open Phoenix
        </Button>
      )}
    </div>
  )
}
