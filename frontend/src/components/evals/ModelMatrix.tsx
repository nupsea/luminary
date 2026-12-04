import { useQuery } from "@tanstack/react-query"

import { Badge } from "@/components/ui/badge"
import { Notice } from "@/components/ui/notice"
import { apiGet } from "@/lib/apiClient"
import { buildModelMatrix, formatStructural } from "@/lib/modelMatrix"

import { EvalEmpty, EvalError, EvalSkeleton } from "./EvalStates"
import type { EvalRunFull } from "./types"

/**
 * One column per model, one row per structural metric.
 *
 * Judged scores are deliberately absent: a cross-model faithfulness delta is a
 * style artifact, and one was spent on a model decision here before. Retrieval
 * metrics are absent for a different reason — they have no generation-model
 * term at all, so putting them in this table lets corpus noise read as a model
 * difference.
 */
export function ModelMatrix() {
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["eval-runs", "model-matrix"],
    queryFn: () => apiGet<EvalRunFull[]>("/evals/runs", { limit: 200 }),
  })

  if (isLoading) return <EvalSkeleton />
  if (isError) return <EvalError error={error} />

  const matrix = buildModelMatrix(data ?? [])

  if (matrix.models.length === 0) {
    return (
      <EvalEmpty>
        No runs carry a resolved model yet. Run <code>make eval-matrix MODELS=a,b</code> and each
        model appears here as a column.
      </EvalEmpty>
    )
  }

  return (
    <div>
      <p className="mb-3 max-w-3xl text-caption text-ink-2">
        The structural tier only — what the model emitted before anything repaired it, how much of
        what was asked for arrived, and how much the deterministic card gate threw away. These are
        the numbers allowed to decide a model swap. Judged scores and retrieval metrics are not
        here: the first are style, the second have no model term in them.
      </p>

      {matrix.models.length === 1 && (
        <Notice tone="caution" className="mb-3">
          Only one model has been measured, so there is nothing to compare yet.
        </Notice>
      )}

      {matrix.fingerprints.length > 1 && (
        <Notice tone="caution" className="mb-3">
          These columns were not all measured against the same corpus or funnel
          ({matrix.fingerprints.length} distinct provenances). Re-ingesting one document has moved
          an untouched document's score by as much as a model change did — read them as separate
          measurements, not as a ranking.
        </Notice>
      )}

      {matrix.identicalKeys.length > 0 && matrix.models.length > 1 && (
        <Notice tone="caution" className="mb-3">
          Identical on every model: <code>{matrix.identicalKeys.join(", ")}</code>. Two models do
          not produce the same number to full precision on work that depends on them, so a metric
          that never moves measured something else — a stored artifact replayed, or a path the
          model switch never reached. It does not mean the models are equivalent.
        </Notice>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-ui">
          <thead>
            <tr className="lum-eyebrow border-b border-hairline text-left">
              <th className="py-1.5 pr-3 font-bold">metric</th>
              {matrix.models.map((model) => (
                <th key={model} className="py-1.5 pr-3 text-right font-bold">
                  {model}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => (
              <tr key={row.key} className="border-b border-hairline last:border-0">
                <td className="py-1.5 pr-3 font-medium text-ink-1">
                  {row.key}
                  {row.identical && matrix.models.length > 1 ? (
                    <Badge
                      variant="caution"
                      className="ml-2"
                      title="Identical on every model — this metric did not measure the model."
                    >
                      did not move
                    </Badge>
                  ) : null}
                </td>
                {matrix.models.map((model) => (
                  <td key={model} className="py-1.5 pr-3 text-right tabular-nums">
                    {row.cells[model] == null
                      ? "—"
                      : formatStructural(row.metric, row.cells[model])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
