import { useMemo, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Play } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import {
  fetchEvalModels,
  isExternalJudge,
  judgeOptionsFrom,
  toSelection,
  type DatasetSelection,
} from "./api"
import type { GoldenDataset } from "./types"
import { apiPost, detailFromError } from "@/lib/apiClient"

type Mode = "retrieval" | "generation" | "ablation"

const HINT = "mt-3 rounded-md bg-sunken px-3 py-2 text-caption text-ink-2"

interface RunConsoleProps {
  datasets: GoldenDataset[]
  value: DatasetSelection | null
  onChange: (selection: DatasetSelection | null) => void
  running: boolean
  runningLabel: string | null
  onStarted: (label: string) => void
}

export function RunConsole({
  datasets,
  value,
  onChange,
  running,
  runningLabel,
  onStarted,
}: RunConsoleProps) {
  // Every dataset, generated and file-backed alike — one console runs them
  // all with the same options. Datasets still generating stay visible but
  // disabled so a selected-but-unrunnable row reads as "not ready" instead
  // of a blank select.
  const options = useMemo(() => {
    const generated = datasets
      .filter((d) => d.source === "db" && d.id)
      .map((d) => ({ sel: toSelection(d), runnable: d.status === "complete" }))
      .filter((o): o is { sel: DatasetSelection; runnable: boolean } => o.sel !== null)
    const files = datasets
      .filter((d) => d.source === "file")
      .map((d) => ({ sel: toSelection(d), runnable: true }))
      .filter((o): o is { sel: DatasetSelection; runnable: boolean } => o.sel !== null)
    return { generated, files, all: [...generated, ...files] }
  }, [datasets])

  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>("retrieval")
  const [rerank, setRerank] = useState(false)
  const [judgeModel, setJudgeModel] = useState("")
  const [maxQuestions, setMaxQuestions] = useState(50)

  const generation = mode === "generation"
  const ablation = mode === "ablation"

  const modelsQuery = useQuery({
    queryKey: ["eval-models"],
    queryFn: fetchEvalModels,
    staleTime: 60_000,
  })
  const judgeOptions = judgeOptionsFrom(modelsQuery.data, "None — faithfulness only (no judge)")

  const fallback = options.all.find((o) => o.runnable) ?? options.all[0] ?? null
  const selected = value
    ? (options.all.find((o) => o.sel.source === value.source && o.sel.key === value.key) ?? {
        sel: value,
        runnable: false,
      })
    : fallback
  const selection = selected?.sel ?? null
  const runnable = selected?.runnable ?? false
  const external = generation && isExternalJudge(judgeModel)

  const runMutation = useMutation({
    mutationFn: async () => {
      if (!selection) throw new Error("Pick a dataset first")
      const payload = {
        judge_model: generation ? judgeModel : "",
        rerank: ablation ? false : rerank,
        ablation,
        generate: generation,
        max_questions: maxQuestions,
      }
      try {
        return selection.source === "db"
          ? await apiPost(`/evals/datasets/${selection.key}/run`, {
              ...payload,
              check_citations: false,
            })
          : await apiPost("/evals/run", { ...payload, dataset: selection.key })
      } catch (err) {
        throw detailFromError(err, "Failed to start eval")
      }
    },
    onSuccess: () => {
      const cfg = ablation
        ? "strategy ablation"
        : generation
          ? `generation${rerank ? " · rerank on" : ""}`
          : `retrieval${rerank ? " · rerank on" : ""}`
      const judge =
        generation && judgeModel ? ` · judge ${judgeModel.split("/").pop()}` : ""
      onStarted(`${selection?.name ?? ""} · ${cfg}${judge}`)
      toast.success("Eval started")
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Run failed"),
  })

  return (
    <div className="rounded-lg border border-hairline bg-raised p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui font-semibold text-ink-1">Run an evaluation</h2>
        <div className="flex items-center gap-2">
          {running && (
            <Badge variant="caution" className="h-auto min-h-5 py-0.5">
              <span className="inline-block size-2 shrink-0 animate-pulse rounded-full bg-caution" />
              {runningLabel ?? "running…"}
            </Badge>
          )}
          {/* On a phone the form starts folded: open, it filled the first screen above the results. */}
          <Button
            variant="ghost"
            aria-expanded={open}
            aria-controls="run-console-form"
            onClick={() => setOpen((o) => !o)}
            className="sm:hidden"
          >
            {open ? "Hide" : "Set up a run"}
          </Button>
        </div>
      </div>

      <div id="run-console-form" className={cn("mt-3 flex-col", open ? "flex" : "hidden sm:flex")}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* min-w-0: a native select sizes to its longest option and ran into the next column. */}
        <label className="grid min-w-0 gap-1.5">
          <span className="lum-eyebrow">Dataset</span>
          <Select
            value={selection ? `${selection.source}:${selection.key}` : ""}
            onChange={(e) => {
              const next = options.all.find(
                (o) => `${o.sel.source}:${o.sel.key}` === e.target.value,
              )
              onChange(next?.sel ?? null)
            }}
          >
            {options.all.length === 0 && <option value="">No datasets</option>}
            {options.generated.length > 0 && (
              <optgroup label="Generated datasets">
                {options.generated.map(({ sel, runnable: ok }) => (
                  <option
                    key={`${sel.source}:${sel.key}`}
                    value={`${sel.source}:${sel.key}`}
                    disabled={!ok}
                  >
                    {sel.name}
                    {ok ? "" : " (generating…)"}
                  </option>
                ))}
              </optgroup>
            )}
            {options.files.length > 0 && (
              <optgroup label="File goldens">
                {options.files.map(({ sel }) => (
                  <option key={`${sel.source}:${sel.key}`} value={`${sel.source}:${sel.key}`}>
                    {sel.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        </label>

        <label className="grid min-w-0 gap-1.5">
          <span className="lum-eyebrow">Mode</span>
          <Select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
            <option value="retrieval">Retrieval only — fast HR@5 / MRR</option>
            <option value="generation">Generation — answers + faithfulness</option>
            <option value="ablation">Strategy ablation (vector/fts/graph/rrf/+rerank)</option>
          </Select>
        </label>

        <label className="grid min-w-0 gap-1.5">
          <span
            className="lum-eyebrow truncate"
            title="Optional. Faithfulness is scored without a judge; a judge adds answer relevance."
          >
            Judge (answer relevance){generation ? " — optional" : " — generation only"}
          </span>
          <Select
            value={generation ? judgeModel : ""}
            disabled={!generation}
            onChange={(e) => setJudgeModel(e.target.value)}
          >
            {judgeOptions.map((m) => (
              <option key={m.value || "none"} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </label>

        <label className="grid min-w-0 gap-1.5">
          <span className="lum-eyebrow">Max questions: {maxQuestions}</span>
          <input
            type="range"
            min={5}
            max={100}
            step={5}
            value={maxQuestions}
            onChange={(e) => setMaxQuestions(Number(e.target.value))}
            className="h-9 w-full accent-action"
          />
        </label>
      </div>

      {mode === "retrieval" && (
        <p className={HINT}>
          Retrieval metrics only (HR@5 / MRR / nDCG). No answers are generated, so Faithfulness
          is not scored — switch Mode to Generation for that.
        </p>
      )}
      {generation && !judgeModel && (
        <p className={HINT}>
          Answers are generated live by the app QA pipeline, then scored for Faithfulness by the
          local NLI model (HHEM) — deterministic, no LLM cost. Add a judge above for answer
          relevance. Expect roughly a minute per question locally; lower Max questions for a quick
          read.
        </p>
      )}
      {generation && judgeModel && (
        <p className={HINT}>
          Judged run: every question gets a live /qa answer, scored for Faithfulness (HHEM) plus
          answer relevance by the judge. With local models expect roughly a minute per question —
          lower Max questions for a quick read.
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {!ablation && (
          <label className="flex items-center gap-2 text-ui text-ink-1">
            <input
              type="checkbox"
              checked={rerank}
              onChange={(e) => setRerank(e.target.checked)}
              className="size-4 accent-action"
            />
            Cross-encoder reranker
          </label>
        )}
        {external && <span className="text-caption text-caution-fg">Sends chunks to an external API.</span>}
        {selection && !runnable && (
          <span className="text-caption text-ink-2">
            {selection.name} is still generating — pick another dataset or wait.
          </span>
        )}
        <Button
          variant="primary"
          size="md"
          disabled={runMutation.isPending || !selection || !runnable}
          onClick={() => runMutation.mutate()}
          className="ml-auto"
        >
          <Play aria-hidden />
          Run
        </Button>
      </div>
      </div>
    </div>
  )
}
