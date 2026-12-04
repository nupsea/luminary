import { useState } from "react"
import { ArrowDown, ArrowDownRight, ArrowRight, ArrowUp } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { cn } from "@/lib/utils"
import { THRESHOLDS } from "./thresholds"
import type { AblationArm, EvalRunFull } from "./types"

type MetricKey = "hit_rate_5" | "mrr" | "ndcg_10"

const METRICS: { key: MetricKey; label: string; threshold: number }[] = [
  { key: "hit_rate_5", label: "HR@5", threshold: THRESHOLDS.hit_rate_5 },
  { key: "mrr", label: "MRR@5", threshold: THRESHOLDS.mrr },
  { key: "ndcg_10", label: "nDCG@10", threshold: THRESHOLDS.ndcg_10 },
]

// The pipeline as the reader should walk it: pick a single signal, fuse the
// signals, then re-score the fused pool. Each stage lists the arms measured for
// it; the shipped arm is the last step of the last stage.
const STAGES: { id: string; label: string; hint: string; arms: string[] }[] = [
  {
    id: "single",
    label: "1 · Single retriever",
    hint: "one signal, no fusion — two indexes, plus vector over an expanded query",
    arms: ["vector", "fts", "graph"],
  },
  {
    id: "fusion",
    label: "2 · Reciprocal-rank fusion",
    hint: "combine every signal into one ranked pool",
    arms: ["rrf"],
  },
  {
    id: "rerank",
    label: "3 · Cross-encoder rerank",
    hint: "re-score the fused pool with the cross-encoder",
    arms: ["rrf+rerank-ce", "rrf+rerank"],
  },
]

const ARM_LABEL: Record<string, string> = {
  vector: "Vector (embeddings)",
  fts: "Full-text (BM25)",
  // Not a third index: vector search over a graph-expanded query.
  graph: "Vector + graph-expanded query",
  rrf: "RRF fusion",
  "rrf+rerank-ce": "+ Rerank (CE only)",
  "rrf+rerank": "+ Rerank (blended)",
}

const SHIPPED_ARM = "rrf+rerank"

const INCREMENTS: { from: string; to: string; label: string }[] = [
  { from: "single", to: "fusion", label: "Fusion over best single retriever" },
  { from: "fusion", to: "rerank", label: "Rerank over fusion" },
]

function metricOf(arm: AblationArm | undefined, key: MetricKey): number | null {
  if (!arm) return null
  const v = key === "ndcg_10" ? arm.ndcg_10 : arm[key]
  return typeof v === "number" ? v : null
}

function pct(v: number | null | undefined): string {
  return v == null ? "—" : `${(v * 100).toFixed(1)}%`
}

function pts(v: number): string {
  return `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}`
}

// Best value reached anywhere within a stage, on the active metric — this is
// what the next stage has to beat for its increment chip to read positive.
function stageBest(
  arms: Record<string, AblationArm>,
  stageId: string,
  metric: MetricKey,
): number | null {
  const stage = STAGES.find((s) => s.id === stageId)
  if (!stage) return null
  let best: number | null = null
  for (const key of stage.arms) {
    const v = metricOf(arms[key], metric)
    if (v != null && (best == null || v > best)) best = v
  }
  return best
}

/** Within half a hundredth of a point either way reads as no change. */
function deltaInk(delta: number): string {
  if (delta > 0.0005) return "text-positive-fg"
  if (delta < -0.0005) return "text-negative-fg"
  return "text-ink-2"
}

function IncrementChip({ delta, label }: { delta: number | null; label: string }) {
  if (delta == null) return null
  const Icon = delta > 0.0005 ? ArrowUp : delta < -0.0005 ? ArrowDown : ArrowRight
  return (
    <div className="flex flex-wrap items-center gap-2 py-2 sm:pl-44">
      <ArrowDownRight aria-hidden className="size-3.5 text-ink-3" />
      <span className="text-caption text-ink-2">{label}</span>
      <span
        className={cn(
          "inline-flex items-center gap-0.5 rounded-full border border-hairline px-2 py-0.5 text-caption font-semibold tabular-nums",
          deltaInk(delta),
        )}
      >
        <Icon aria-hidden className="size-3" />
        {pts(delta)} pts
      </span>
    </div>
  )
}

function ArmBar({
  armKey,
  arm,
  metric,
  ceiling,
  isBestSingle,
}: {
  armKey: string
  arm: AblationArm | undefined
  metric: MetricKey
  ceiling: number | null
  isBestSingle: boolean
}) {
  const value = metricOf(arm, metric)
  const shipped = armKey === SHIPPED_ARM
  const width = value == null ? 0 : Math.max(0, Math.min(1, value)) * 100
  const gate = METRICS.find((m) => m.key === metric)?.threshold ?? 0
  const other = METRICS.filter((m) => m.key !== metric)
  // Below `sm` the label sits above its bar: three fixed columns leave the bar no width at 390px.
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
      <div className="flex w-full shrink-0 items-center gap-1.5 sm:w-44">
        <span
          className={cn("truncate text-ui", shipped ? "font-semibold text-ink-1" : "text-ink-2")}
          title={ARM_LABEL[armKey] ?? armKey}
        >
          {ARM_LABEL[armKey] ?? armKey}
        </span>
        {shipped && <Badge variant="brand">shipped</Badge>}
        {isBestSingle && !shipped && <Badge>best</Badge>}
      </div>

      <div
        className="relative h-6 min-w-0 flex-1 overflow-hidden rounded-sm bg-sunken"
        title={`${ARM_LABEL[armKey] ?? armKey} — ${METRICS.find((m) => m.key === metric)?.label}: ${pct(value)}`}
      >
        <div
          className={cn("absolute inset-y-0 left-0 rounded-r-sm bg-chart-1", !shipped && "opacity-60")}
          style={{ width: `${width}%` }}
        />
        {/* gate threshold — hairline, always shown */}
        <div
          className="absolute inset-y-0 w-px bg-ink-3"
          style={{ left: `${gate * 100}%` }}
          title={`gate ≥ ${(gate * 100).toFixed(0)}%`}
        />
        {/* L1 pool recall ceiling — only meaningful for HR@5 (a recall proxy) */}
        {metric === "hit_rate_5" && ceiling != null && (
          <div
            className="absolute inset-y-0 w-px bg-chart-4"
            style={{ left: `${ceiling * 100}%` }}
            title={`L1 pool recall ceiling ${(ceiling * 100).toFixed(0)}%`}
          />
        )}
      </div>

      <div className="flex shrink-0 items-baseline justify-end gap-2 sm:w-44">
        <span className={cn("text-ui font-semibold tabular-nums", value == null ? "text-ink-3" : "text-ink-1")}>
          {pct(value)}
        </span>
        <span className="hidden text-caption tabular-nums text-ink-2 sm:inline">
          {other.map((m) => `${m.label} ${pct(metricOf(arm, m.key))}`).join(" · ")}
        </span>
      </div>
    </div>
  )
}

function PoolRecall({ pool }: { pool: AblationArm }) {
  const depths = Object.keys(pool)
    .filter((k) => k.startsWith("recall_"))
    .map((k) => Number(k.slice("recall_".length)))
    .filter((d) => Number.isFinite(d))
    .sort((a, b) => a - b)
  if (!depths.length) return null
  return (
    <div className="mt-4 rounded-md border border-dashed border-hairline p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="text-ui font-medium text-ink-1">L1 candidate-pool recall</span>
        <span className="text-caption text-ink-2">
          ceiling the reranker can reach — gold present in the raw RRF pool
        </span>
      </div>
      <div className="grid gap-1.5">
        {depths.map((d) => {
          const v = pool[`recall_${d}`]
          const width = typeof v === "number" ? Math.max(0, Math.min(1, v)) * 100 : 0
          return (
            <div key={d} className="flex items-center gap-3">
              <span className="w-12 shrink-0 text-caption tabular-nums text-ink-2">@{d}</span>
              <div className="relative h-3.5 flex-1 overflow-hidden rounded-sm bg-sunken">
                <div className="absolute inset-y-0 left-0 rounded-r-sm bg-chart-4 opacity-70" style={{ width: `${width}%` }} />
              </div>
              <span className="w-12 shrink-0 text-right text-caption font-medium tabular-nums text-ink-1">
                {pct(typeof v === "number" ? v : null)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function StrategyFunnel({ run }: { run: EvalRunFull }) {
  const [metric, setMetric] = useState<MetricKey>("hit_rate_5")
  const arms = run.ablation_metrics
  if (!arms) return null

  const pool = arms["rrf-pool"] as AblationArm | undefined
  const ceiling = pool
    ? (() => {
        const depths = Object.keys(pool)
          .filter((k) => k.startsWith("recall_"))
          .map((k) => Number(k.slice("recall_".length)))
          .filter((d) => Number.isFinite(d))
          .sort((a, b) => b - a)
        const top = depths[0]
        const v = top != null ? pool[`recall_${top}`] : null
        return typeof v === "number" ? v : null
      })()
    : null

  // The single retriever that wins on the active metric gets the "best" tag —
  // it is the one fusion is really competing against.
  const singleStage = STAGES[0]
  let bestSingleKey: string | null = null
  let bestSingleVal = -1
  for (const key of singleStage.arms) {
    const v = metricOf(arms[key], metric)
    if (v != null && v > bestSingleVal) {
      bestSingleVal = v
      bestSingleKey = key
    }
  }

  const ceOnly = arms["rrf+rerank-ce"]
  const blended = arms[SHIPPED_ARM]
  const blendGain =
    ceOnly && blended
      ? (metricOf(blended, metric) ?? 0) - (metricOf(ceOnly, metric) ?? 0)
      : null

  return (
    <div className="rounded-lg border border-hairline bg-raised p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui font-semibold text-ink-1">Retrieval strategy funnel</h3>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            label="Funnel metric"
            value={metric}
            options={METRICS.map((m) => ({ value: m.key, label: m.label }))}
            onChange={setMetric}
          />
          <span className="text-caption text-ink-2">{new Date(run.run_at).toLocaleString()}</span>
        </div>
      </div>
      <p className="mb-4 text-caption text-ink-2">
        Each bar is one retrieval strategy on the same golden set. Walk it top to bottom to see
        what each choice adds; the chips between stages are the increment on{" "}
        {METRICS.find((m) => m.key === metric)?.label}.
      </p>

      <div className="grid gap-3">
        {STAGES.map((stage, i) => {
          const stageArms = stage.arms.filter((k) => arms[k])
          if (!stageArms.length) return null
          const inc = INCREMENTS.find((x) => x.to === stage.id)
          const delta =
            inc != null
              ? (() => {
                  const from = stageBest(arms, inc.from, metric)
                  const to = stageBest(arms, inc.to, metric)
                  return from != null && to != null ? to - from : null
                })()
              : null
          return (
            <div key={stage.id}>
              {i > 0 && inc && <IncrementChip delta={delta} label={inc.label} />}
              <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
                <span className="lum-eyebrow text-ink-1">{stage.label}</span>
                <span className="text-caption text-ink-2">{stage.hint}</span>
              </div>
              {stageArms.map((key) => (
                <ArmBar
                  key={key}
                  armKey={key}
                  arm={arms[key]}
                  metric={metric}
                  ceiling={ceiling}
                  isBestSingle={key === bestSingleKey}
                />
              ))}
            </div>
          )
        })}
      </div>

      {blendGain != null && (
        <p className="mt-3 text-caption text-ink-2">
          Blending the RRF rank back into the cross-encoder score adds{" "}
          <span className={cn("font-semibold tabular-nums", deltaInk(blendGain))}>{pts(blendGain)} pts</span>{" "}
          over the cross-encoder alone on {METRICS.find((m) => m.key === metric)?.label}.
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-chart-1" />
          shipped arm
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm bg-chart-1 opacity-60" />
          other arms
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-px bg-ink-3" />
          gate threshold
        </span>
        {metric === "hit_rate_5" && ceiling != null && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-px bg-chart-4" />
            L1 pool ceiling
          </span>
        )}
      </div>

      {pool && <PoolRecall pool={pool} />}
    </div>
  )
}
