import { Fragment, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ChevronRight } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { EvalEmpty } from "./EvalStates"
import { metricColor, shippedAblationArm, THRESHOLDS } from "./thresholds"
import type { AblationArm, EvalRunFull } from "./types"
import { apiGet } from "@/lib/apiClient"

async function fetchEvalRuns(params: {
  dataset_name?: string
  eval_kind?: string
  model?: string
  limit: number
}): Promise<EvalRunFull[]> {
  return apiGet<EvalRunFull[]>("/evals/runs", {
    limit: params.limit,
    dataset_name: params.dataset_name || undefined,
    eval_kind: params.eval_kind || undefined,
    model: params.model || undefined,
  })
}

function pct(v: number | null | undefined): string {
  if (v == null) return "—"
  return `${Math.round(v * 100)}%`
}

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString()
  } catch {
    return iso
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" ? v : null
}

// One row model per eval kind: which numbers go in the metric columns, what
// the config was, and the kind-specific detail text. Kills the n/a wall —
// every cell either carries a real value or explains itself in Details.
function rowView(run: EvalRunFull) {
  const x = run.extra_metrics ?? {}
  const rerank = x.rerank == null ? null : Boolean(x.rerank)
  let hr5 = run.hit_rate_5
  let mrr = run.mrr
  let config = rerank == null ? "—" : rerank ? "rerank on" : "rerank off"
  const details: string[] = []

  if (run.status === "failed") {
    return {
      hr5: null,
      mrr: null,
      config,
      details: run.error_message || "run failed — check backend logs",
    }
  }

  if (run.eval_kind === "ablation") {
    const shipped = shippedAblationArm(run)
    hr5 = shipped?.arm.hit_rate_5 ?? null
    mrr = shipped?.arm.mrr ?? null
    config = shipped ? `ablation · ${shipped.label}` : "ablation"
    const arms = run.ablation_metrics ?? {}
    const others = ["vector", "fts", "graph", "rrf"]
      .filter((s) => arms[s] && shipped?.label !== s)
      .map((s) => `${s} ${pct(arms[s].hit_rate_5)}/${pct(arms[s].mrr)}`)
    if (others.length) details.push(others.join(" · "))
    // Pure cross-encoder (blend=0) vs the shipped blended rrf+rerank in the
    // HR@5 column: the gap is what the RRF/CE blend buys over CE alone.
    const ce = arms["rrf+rerank-ce"]
    if (ce && shipped?.label !== "rrf+rerank-ce") {
      details.push(`CE-only ${pct(ce.hit_rate_5)}/${pct(ce.mrr)}`)
    }
    // L1 recall ceiling: Recall@K of the raw RRF pool (no rerank). A flat
    // reranked HR@5 is ambiguous — this separates "gold missing from the pool"
    // (L1 problem) from "reranker failed to lift it" (L2 problem).
    const pool = arms["rrf-pool"]
    if (pool) {
      const depths = Object.keys(pool)
        .filter((k) => k.startsWith("recall_"))
        .map((k) => Number(k.slice("recall_".length)))
        .filter((d) => Number.isFinite(d))
        .sort((a, b) => a - b)
      if (depths.length) {
        const parts = depths.map((d) => `@${d} ${pct(pool[`recall_${d}`])}`).join(" / ")
        details.push(`L1 pool recall ${parts}`)
      }
    }
  }
  if (run.eval_kind === "routing") {
    details.push(`routing ${pct(run.routing_accuracy)}`)
  }
  if (run.eval_kind === "corpus_routing") {
    // Unscoped "All documents" routing. HR@5 (the column) is corpus-wide and
    // runs below scoped ablations by design; route@1/@5 = top-1/5 chunk is from
    // the gold document. Typo variant (if run) shows spell-correction robustness.
    config = "corpus-wide"
    const parts = [
      `route@1 ${pct(run.routing_accuracy)}`,
      `route@5 ${pct(num(x.route_5))}`,
    ]
    const t1 = num(x.route_1_typo)
    if (t1 != null) {
      parts.push(`typo route@1 ${pct(t1)} · HR@5 ${pct(num(x.hr_5_typo))}`)
    }
    details.push(parts.join(" · "))
  }
  if (run.eval_kind === "topic") {
    details.push(`F1 ${pct(num(x.topic_f1))} · junk ${pct(num(x.junk_rate))}`)
  }
  if (run.eval_kind === "generation" || run.eval_kind === "citation") {
    const answerModel = typeof x.answer_model === "string" ? x.answer_model : null
    if (answerModel) details.push(`answers: ${answerModel}`)
    // Split the QA outcome: answered / declined (not_found, a real product
    // "I don't know") / failed (timeout or error). Never lump a decline in
    // with a failure — they mean opposite things about the pipeline.
    const qaTotal = num(x.qa_total_calls)
    const qaAnswered = num(x.qa_answered_calls)
    const qaDeclined = num(x.qa_not_found_calls)
    const qaFailed = num(x.qa_failed_calls)
    if (qaTotal != null && qaAnswered != null) {
      const parts = [`answered ${qaAnswered}/${qaTotal}`]
      if (qaDeclined) parts.push(`declined ${qaDeclined}`)
      if (qaFailed) parts.push(`failed ${qaFailed}`)
      details.push(parts.join(", "))
    } else if (qaFailed != null && qaFailed > 0) {
      details.push(`qa failed ${qaFailed}/${qaTotal ?? "?"}`)
    }
    const jFailed = num(x.judge_failed_calls)
    const jTotal = num(x.judge_total_calls)
    if (jFailed != null && jTotal != null && jFailed > 0) {
      details.push(`judge failed ${jFailed}/${jTotal}`)
    }
    if (run.citation_support_rate != null) {
      details.push(`citation support ${pct(run.citation_support_rate)}`)
    }
    if (!answerModel && run.faithfulness != null) {
      details.push("legacy run — judged golden answers, not generated ones")
    }
  }
  if (
    run.eval_kind === "retrieval" &&
    run.model_used !== "no-llm" &&
    run.faithfulness == null
  ) {
    details.push("judge produced no scores")
  }
  return { hr5, mrr, config, details: details.join(" · ") || "—" }
}

// Full ablation breakdown: every arm x {HR@5, MRR, nDCG@10} plus the L1 pool
// recall curve. Rendered in an expandable row so no metric is stranded outside
// the UI -- CE-only vs blended, the depth sweep, and nDCG are all inspectable.
const ARM_ORDER = ["vector", "fts", "graph", "rrf", "rrf+rerank-ce", "rrf+rerank"]
const ARM_LABEL: Record<string, string> = {
  "rrf+rerank-ce": "rrf+rerank (CE-only)",
  "rrf+rerank": "rrf+rerank (blended, shipped)",
}

function AblationDetail({ run }: { run: EvalRunFull }) {
  const arms = run.ablation_metrics ?? {}
  const depthArms = Object.keys(arms)
    .filter((k) => /^rrf\+rerank@\d+$/.test(k))
    .sort((a, b) => Number(a.split("@")[1]) - Number(b.split("@")[1]))
  const armKeys = [...ARM_ORDER.filter((k) => arms[k]), ...depthArms]
  const pool = arms["rrf-pool"] as AblationArm | undefined
  const depths = pool
    ? Object.keys(pool)
        .filter((k) => k.startsWith("recall_"))
        .map((k) => Number(k.slice("recall_".length)))
        .filter((d) => Number.isFinite(d))
        .sort((a, b) => a - b)
    : []

  if (!armKeys.length && !depths.length) {
    return <div className="p-3 text-caption text-ink-2">No ablation metrics recorded.</div>
  }
  return (
    <div className="overflow-x-auto p-3">
      <table className="text-caption">
        <thead>
          <tr className="lum-eyebrow text-left">
            <th className="py-1 pr-6 font-bold">Retrieval arm</th>
            <th className="py-1 pr-6 font-bold">HR@5</th>
            <th className="py-1 pr-6 font-bold">MRR@5</th>
            <th className="py-1 pr-6 font-bold">nDCG@10</th>
          </tr>
        </thead>
        <tbody>
          {armKeys.map((k) => (
            <tr key={k} className="border-t border-hairline">
              <td className="py-1 pr-6 text-ink-1">{ARM_LABEL[k] ?? k}</td>
              <td className="py-1 pr-6 tabular-nums">{pct(arms[k].hit_rate_5)}</td>
              <td className="py-1 pr-6 tabular-nums">{pct(arms[k].mrr)}</td>
              <td className="py-1 pr-6 tabular-nums">{pct(arms[k].ndcg_10)}</td>
            </tr>
          ))}
          {depths.length > 0 && (
            <tr className="border-t border-hairline">
              <td className="py-1 pr-6 text-ink-2">L1 pool recall (raw RRF)</td>
              <td className="py-1 pr-6 tabular-nums text-ink-2" colSpan={3}>
                {depths.map((d) => `@${d} ${pct(pool?.[`recall_${d}`])}`).join("  ·  ")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

export function RunsTab({ polling = false }: { polling?: boolean }) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [datasetFilter, setDatasetFilter] = useState("")
  const [kindFilter, setKindFilter] = useState("")
  const [modelFilter, setModelFilter] = useState("")
  const [limit, setLimit] = useState(50)

  const query = useQuery({
    queryKey: ["eval-runs", datasetFilter, kindFilter, modelFilter, limit],
    queryFn: () =>
      fetchEvalRuns({
        dataset_name: datasetFilter || undefined,
        eval_kind: kindFilter || undefined,
        model: modelFilter || undefined,
        limit,
      }),
    staleTime: polling ? 0 : 30_000,
    refetchInterval: polling ? 6_000 : false,
  })

  return (
    <div className="grid gap-4">
      {polling && (
        <Notice tone="caution">
          <span className="flex items-center gap-2">
            <span className="inline-block size-2 shrink-0 animate-pulse rounded-full bg-caution" />
            Eval running in the background. Checking for results every 6s.
          </span>
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          placeholder="Filter by dataset..."
          aria-label="Filter by dataset"
          className="h-8 w-44 text-ui"
          value={datasetFilter}
          onChange={(e) => setDatasetFilter(e.target.value)}
        />
        <Select
          aria-label="Kind"
          className="w-40 [&_select]:h-8 [&_select]:text-ui"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="">All kinds</option>
          <option value="retrieval">retrieval</option>
          <option value="topic">topic</option>
          <option value="routing">routing</option>
          <option value="corpus_routing">corpus_routing</option>
          <option value="ablation">ablation</option>
          <option value="faithfulness">faithfulness</option>
          <option value="generation">generation</option>
        </Select>
        <Input
          placeholder="Filter by model..."
          aria-label="Filter by model"
          className="h-8 w-44 text-ui"
          value={modelFilter}
          onChange={(e) => setModelFilter(e.target.value)}
        />
        <Select
          aria-label="Runs to show"
          className="w-20 [&_select]:h-8 [&_select]:text-ui"
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
        >
          <option value={25}>25</option>
          <option value={50}>50</option>
          <option value={100}>100</option>
        </Select>
      </div>

      {query.isLoading ? (
        <div className="grid gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : query.isError ? (
        <Notice tone="negative">Failed to load eval runs.</Notice>
      ) : !query.data || query.data.length === 0 ? (
        <EvalEmpty>
          <span className="block font-medium text-ink-1">No eval runs yet</span>
          Run an eval to populate this view.
        </EvalEmpty>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-hairline">
          <table className="w-full text-ui">
            <thead>
              {/* Config, model, time and details are desk detail; a phone keeps the scores. */}
              <tr className="lum-eyebrow border-b border-hairline bg-sunken text-left">
                <th className="py-2 pl-3 pr-3 font-bold">Dataset</th>
                <th className="py-2 pr-3 font-bold">Kind</th>
                <th className="hidden py-2 pr-3 font-bold sm:table-cell">Config</th>
                <th className="hidden py-2 pr-3 font-bold sm:table-cell">Model</th>
                <th className="hidden py-2 pr-3 font-bold sm:table-cell">Run at</th>
                <th className="py-2 pr-3 font-bold" title="Hit rate in top-5, within the source document">HR@5</th>
                <th className="py-2 pr-3 font-bold" title="Mean reciprocal rank over the top-5 retrieved chunks">MRR@5</th>
                <th className="py-2 pr-3 font-bold" title="NLI faithfulness (HHEM) over live /qa answers — grounded in retrieved context">Faith</th>
                <th className="py-2 pr-3 font-bold" title="Answer relevance — judge-gated; blank unless a judge model ran">Rel.</th>
                <th className="hidden py-2 pr-3 font-bold sm:table-cell">Details</th>
              </tr>
            </thead>
            <tbody>
              {query.data.map((run) => {
                const view = rowView(run)
                const expandable = run.eval_kind === "ablation" && run.ablation_metrics != null
                const expanded = expandedId === run.id
                const label = run.dataset_label ?? run.dataset_name
                return (
                  <Fragment key={run.id}>
                  <tr className="border-b border-hairline last:border-0">
                    {/* dataset names are plain slugs — stripMarkdown would eat their underscores.
                        Generated-dataset runs store the dataset id in dataset_name; the
                        backend-resolved label keeps the table human-readable. */}
                    <td className="py-2 pl-3 pr-3 text-ink-1">
                      {expandable ? (
                        <Button
                          variant="ghost"
                          aria-expanded={expanded}
                          onClick={() => setExpandedId(expanded ? null : run.id)}
                          className="-ml-1.5 h-7 gap-1 px-1.5 text-ui font-normal text-ink-1"
                        >
                          <ChevronRight
                            aria-hidden
                            className={cn("text-ink-3 transition-transform", expanded && "rotate-90")}
                          />
                          {label}
                        </Button>
                      ) : (
                        label
                      )}
                    </td>
                    <td className="py-2 pr-3 text-ink-2">
                      {run.status === "failed" ? <Badge variant="negative">failed</Badge> : (run.eval_kind ?? "—")}
                    </td>
                    <td className="hidden py-2 pr-3 text-ink-2 sm:table-cell">{view.config}</td>
                    <td className="hidden py-2 pr-3 text-ink-2 sm:table-cell">{run.model_used}</td>
                    <td className="hidden py-2 pr-3 text-ink-2 sm:table-cell">{fmtDate(run.run_at)}</td>
                    <td className={cn("py-2 pr-3", metricColor(view.hr5, THRESHOLDS.hit_rate_5))}>
                      {pct(view.hr5)}
                    </td>
                    <td className={cn("py-2 pr-3", metricColor(view.mrr, THRESHOLDS.mrr))}>
                      {pct(view.mrr)}
                    </td>
                    <td
                      className={cn(
                        "py-2 pr-3",
                        metricColor(run.faithfulness, THRESHOLDS.faithfulness),
                      )}
                    >
                      {pct(run.faithfulness)}
                    </td>
                    <td
                      className={cn(
                        "py-2 pr-3",
                        metricColor(run.answer_relevance, THRESHOLDS.answer_relevance),
                      )}
                    >
                      {pct(run.answer_relevance)}
                    </td>
                    <td
                      className={cn(
                        "hidden max-w-72 py-2 pr-3 sm:table-cell",
                        run.status === "failed" ? "text-negative-fg" : "text-ink-2",
                      )}
                    >
                      {view.details}
                    </td>
                  </tr>
                  {expandable && expanded && (
                    <tr className="border-b border-hairline bg-sunken last:border-0">
                      {/* Spans every column; it said 9 against 10 and left the last one empty. */}
                      <td colSpan={10} className="p-0">
                        <AblationDetail run={run} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
