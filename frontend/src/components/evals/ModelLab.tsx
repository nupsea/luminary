import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FlaskConical, Loader2, Play, X } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { Input } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Progress } from "@/components/ui/progress"
import {
  estimateSeconds,
  expandTasks,
  formatDuration,
  formatMetric,
  mutatingStages,
  progressPct,
  rowsByTier,
  verdict,
} from "@/lib/modelLab"
import {
  type LabRun,
  type LabRunSummary,
  cancelLabRun,
  fetchLabCatalogue,
  fetchLabRun,
  fetchLabRuns,
  startLabRun,
} from "@/lib/modelLabApi"

import { EvalEmpty, EvalError, EvalSkeleton } from "./EvalStates"

/** The verdict's three tones, on the Notice and status-dot scale. */
type VerdictTone = "good" | "warn" | "bad"
const NOTICE_TONE = { good: "positive", warn: "caution", bad: "negative" } as const
const TONE_DOT: Record<VerdictTone, string> = { good: "bg-positive", warn: "bg-caution", bad: "bg-negative" }
const STATUS_INK: Record<string, string> = { failed: "text-negative-fg", complete: "text-positive-fg" }

function LabNotice({ tone, children }: { tone: VerdictTone; children: React.ReactNode }) {
  return <Notice tone={NOTICE_TONE[tone]}>{children}</Notice>
}

function RunTable({ run }: { run: LabRun }) {
  const groups = rowsByTier(run.rows)
  if (groups.length === 0) {
    return <p className="text-caption text-ink-2">No metrics yet. They appear as each stage finishes.</p>
  }
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.tier}>
          <p className="text-ui font-medium text-ink-1">{group.heading}</p>
          <p className="mb-1 max-w-3xl text-caption text-ink-2">{group.note}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-ui">
              <thead>
                <tr className="lum-eyebrow border-b border-hairline text-left">
                  <th className="py-1.5 pr-3 font-bold">metric</th>
                  {run.models.map((m) => (
                    <th key={m} className="py-1.5 pr-3 text-right font-bold">
                      {m}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {group.rows.map((row) => (
                  <tr key={row.key} className="border-b border-hairline last:border-0">
                    <td className="py-1.5 pr-3 font-medium text-ink-1">
                      {row.key}
                      {row.identical && run.models.length > 1 ? (
                        <Badge
                          variant="caution"
                          className="ml-2"
                          title="Identical on every model — this metric did not measure the model."
                        >
                          did not move
                        </Badge>
                      ) : null}
                    </td>
                    {run.models.map((m) => (
                      <td key={m} className="py-1.5 pr-3 text-right tabular-nums">
                        {formatMetric(row.metric, row.values[m] ?? null)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * One run, collapsed to a line until asked for.
 *
 * Results accumulate for ever, and a page that renders every metric of every
 * past comparison grows without bound. The detail is fetched only when a card
 * is opened, so the list stays the same size whether there are three runs or
 * three hundred.
 */
function RunCard({ summary, defaultOpen }: { summary: LabRunSummary; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const v = verdict(summary)

  const detail = useQuery({
    queryKey: ["model-lab", "run", summary.id],
    queryFn: () => fetchLabRun(summary.id),
    enabled: open,
    refetchInterval: summary.status === "running" ? 5_000 : false,
  })

  return (
    <div className="rounded-lg border border-hairline bg-raised">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left transition-colors hover:bg-hover"
      >
        <span className={`size-2 shrink-0 rounded-full ${TONE_DOT[v.tone]}`} />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink-1">
          {summary.models.map((m) => m.replace("ollama/", "")).join("  vs  ")}
        </span>
        <span className="text-caption text-ink-2">
          {summary.tasks.length} stage{summary.tasks.length === 1 ? "" : "s"}
          {summary.failed_tasks.length > 0 && (
            <span className="ml-2 text-negative-fg">{summary.failed_tasks.length} failed</span>
          )}
        </span>
        <span className="text-caption text-ink-2">{new Date(summary.started_at).toLocaleString()}</span>
        <span className="lum-eyebrow">{summary.status}</span>
      </button>

      {summary.status === "running" && (
        <div className="px-4 pb-2">
          <Progress value={progressPct(summary)} />
          <p className="mt-1 text-caption text-ink-2">
            {summary.completed_units} of {summary.total_units} stage-runs finished
          </p>
        </div>
      )}

      {open && (
        <div className="flex flex-col gap-3 border-t border-hairline p-4">
          {detail.isLoading && <p className="text-caption text-ink-2">Loading results…</p>}
          {detail.isError && (
            <LabNotice tone="bad">
              Could not load this run:{" "}
              {detail.error instanceof Error ? detail.error.message : "unknown error"}
            </LabNotice>
          )}
          {detail.data && <RunDetail run={detail.data} />}
        </div>
      )}
    </div>
  )
}

function RunDetail({ run }: { run: LabRun }) {
  const v = verdict(run)
  const failed = run.arms.flatMap((a) => a.failed_tasks.map((t) => `${a.model} ${t}`))
  return (
    <div className="flex flex-col gap-3">
      {run.status === "running" && (
        <div>
          <Progress value={progressPct(run)} />
          <p className="mt-1 text-caption text-ink-2">
            {run.completed_units} of {run.total_units} stage-runs finished
          </p>
        </div>
      )}

      <LabNotice tone={v.tone}>{v.text}</LabNotice>

      {run.restore_error && (
        <LabNotice tone="bad">
          The model you had selected could not be restored ({run.restore_error}). This app is now
          serving a model you did not choose — set it back in Settings.
        </LabNotice>
      )}
      {failed.length > 0 && (
        <LabNotice tone="warn">
          Excluded from the comparison because they did not finish: {failed.join(", ")}. A partial
          pass is not evidence.
        </LabNotice>
      )}
      {run.separation?.unmeasured_tasks?.length ? (
        <LabNotice tone="warn">
          Every metric matched on: {run.separation.unmeasured_tasks.join(", ")}. Two models do not
          score the same to full precision on work that depends on them, so that stage measured
          something other than the model.
        </LabNotice>
      ) : null}

      <div>
        <p className="mb-1 text-ui font-medium text-ink-1">Stages</p>
        <div className="overflow-x-auto">
          <table className="w-full text-ui">
            <tbody>
              {run.arms.flatMap((arm) =>
                arm.tasks.map((t) => (
                  <tr key={`${arm.model}-${t.task}`} className="border-b border-hairline align-top last:border-0">
                    <td className="py-1.5 pr-3 text-ink-2">{arm.model}</td>
                    <td className="py-1.5 pr-3 font-medium text-ink-1">{t.task}</td>
                    <td className="py-1.5 pr-3">
                      <span className={STATUS_INK[t.status] ?? "text-ink-2"}>{t.status}</span>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-ink-2">
                      {t.duration_s == null ? "—" : `${Math.round(t.duration_s)}s`}
                    </td>
                    <td className="py-1.5 text-ink-2">
                      {t.error && <div className="text-negative-fg">{t.error}</div>}
                      {t.warnings.slice(0, 3).map((w) => (
                        <div key={w} className="text-caution-fg">
                          {w}
                        </div>
                      ))}
                      {t.stderr_tail.length > 0 && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-caption">runner output</summary>
                          <pre className="mt-1 max-w-full overflow-x-auto rounded-md border border-hairline bg-sunken p-2 font-mono text-caption">
                            {t.stderr_tail.join("\n")}
                          </pre>
                        </details>
                      )}
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </div>

      <RunTable run={run} />
    </div>
  )
}

/**
 * Compare models across the Luminary workflow, on demand.
 *
 * A run owns the model selection for its whole duration and some stages write
 * generated content into the library, so the form says so before you start and
 * the page keeps polling until the model is handed back.
 */
export function ModelLab() {
  const queryClient = useQueryClient()
  const [models, setModels] = useState<string[]>([])
  const [stages, setStages] = useState<string[]>(["intent"])
  const [qaDatasets, setQaDatasets] = useState<string[]>([])
  const [maxQuestions, setMaxQuestions] = useState(20)

  const catalogue = useQuery({
    queryKey: ["model-lab", "catalogue"],
    queryFn: fetchLabCatalogue,
    refetchInterval: 10_000,
  })

  const runs = useQuery({
    queryKey: ["model-lab", "runs"],
    queryFn: fetchLabRuns,
    // Poll while anything is in flight; a stage can take twenty minutes and a
    // page that stops updating is indistinguishable from one that broke.
    refetchInterval: (q) =>
      (q.state.data ?? []).some((r) => r.status === "running") ? 5_000 : false,
  })

  const start = useMutation({
    mutationFn: startLabRun,
    onSuccess: () => {
      toast.success("Comparison started")
      void queryClient.invalidateQueries({ queryKey: ["model-lab"] })
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : "Could not start the comparison")
    },
  })

  const cancel = useMutation({
    mutationFn: cancelLabRun,
    onSuccess: () => {
      toast.message("Stopping after the stage in flight")
      void queryClient.invalidateQueries({ queryKey: ["model-lab"] })
    },
  })

  if (catalogue.isLoading) return <EvalSkeleton rows={4} />
  if (catalogue.isError || !catalogue.data) return <EvalError error={catalogue.error} what="the model lab" />

  const cat = catalogue.data
  const tasks = expandTasks(stages, qaDatasets)
  const seconds = estimateSeconds(cat.tasks, stages, qaDatasets, models.length, maxQuestions)
  const willWrite = mutatingStages(cat.tasks, stages)
  const busy = cat.busy || start.isPending
  const runList = runs.data ?? []
  const active = runList.find((r) => r.status === "running")

  const toggle = (list: string[], value: string, set: (v: string[]) => void) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-raised p-4">
        <div className="flex items-center gap-2">
          <FlaskConical aria-hidden className="size-4 text-ink-2" />
          <h3 className="text-ui font-semibold text-ink-1">Compare models</h3>
        </div>
        <p className="max-w-3xl text-caption text-ink-2">
          Runs the workflow stages against each model in turn and reports the structural tier — the
          only metrics allowed to decide a swap. Judged scores are shown but never gate, and
          retrieval metrics are excluded because they have no generation-model term in them.
        </p>

        <div className="flex flex-col gap-1.5">
          <span className="lum-eyebrow">Models</span>
          <div className="flex flex-wrap gap-1.5">
            {cat.installed_models.map((m) => (
              <Chip key={m} selected={models.includes(m)} onClick={() => toggle(models, m, setModels)}>
                {m.replace("ollama/", "")}
              </Chip>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="lum-eyebrow">Stages</span>
          <div className="flex flex-wrap gap-1.5">
            {[...cat.tasks.map((t) => ({ key: t.key, label: t.label })), { key: "qa", label: "Answering" }].map(
              (t) => (
                <Chip key={t.key} selected={stages.includes(t.key)} onClick={() => toggle(stages, t.key, setStages)}>
                  {t.label}
                </Chip>
              ),
            )}
          </div>
        </div>

        {stages.includes("qa") && (
          <div className="flex flex-col gap-1.5">
            <span className="lum-eyebrow">Answering datasets</span>
            <p className="text-caption text-ink-2">
              One run each, so a model bad at contracts and fine at prose shows as exactly that.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {cat.qa_datasets.map((d) => (
                <Chip key={d} selected={qaDatasets.includes(d)} onClick={() => toggle(qaDatasets, d, setQaDatasets)}>
                  {d}
                </Chip>
              ))}
            </div>
            <label className="mt-1 flex items-center gap-2 text-caption text-ink-2">
              Questions per dataset
              <Input
                type="number"
                min={0}
                max={500}
                value={maxQuestions}
                onChange={(e) => setMaxQuestions(Number(e.target.value))}
                className="h-8 w-20"
              />
              <span>0 = every row</span>
            </label>
          </div>
        )}

        <LabNotice tone="warn">
          A comparison owns the model selection for its whole duration, so other Quality runs are
          refused while it works and the app answers with whichever candidate is loaded. Expect it
          to use the machine hard — it is one local model generating continuously.
        </LabNotice>

        {willWrite.length > 0 && (
          <LabNotice tone="warn">
            {willWrite.join(" and ")} generate content into your library, and the whole run changes
            the selected model until it finishes (currently {cat.current_model}). It is put back at
            the end.
          </LabNotice>
        )}

        {models.length === 1 && (
          <LabNotice tone="warn">
            One model measures a baseline; it does not compare anything. Pick a second to get a
            verdict.
          </LabNotice>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            size="md"
            onClick={() =>
              start.mutate({ models, tasks, qa_datasets: qaDatasets, max_questions: maxQuestions })
            }
            disabled={busy || models.length === 0 || tasks.length === 0}
          >
            {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Play aria-hidden />}
            {cat.busy ? "A comparison is running" : "Start comparison"}
          </Button>
          {tasks.length > 0 && models.length > 0 && (
            <span className="text-caption text-ink-2">
              {models.length} model(s) × {tasks.length} stage(s) — roughly{" "}
              {formatDuration(seconds)}
            </span>
          )}
          {active && (
            <Button size="md" onClick={() => cancel.mutate(active.id)}>
              <X aria-hidden />
              Stop after this stage
            </Button>
          )}
        </div>
      </div>

      {runList.length === 0 ? (
        <EvalEmpty>No comparisons yet. Pick two models and a stage above.</EvalEmpty>
      ) : (
        <div className="flex flex-col gap-2">
          {runList.map((run, i) => (
            // The newest run, or whatever is in flight, opens on arrival; older
            // ones stay a line until asked for.
            <RunCard
              key={run.id}
              summary={run}
              defaultOpen={run.status === "running" || i === 0}
            />
          ))}
        </div>
      )}
    </div>
  )
}
