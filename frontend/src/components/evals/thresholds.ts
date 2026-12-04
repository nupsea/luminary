import type { AblationArm, EvalRunFull } from "./types"

// Single source of truth for eval quality gates. Must match the backend gates
// in evals/run_eval.py THRESHOLDS — do not fork per-view copies.
// ndcg_10 is provisional / report-only there too: shown against this bar but
// never asserted until graded goldens exist and baselines are recorded.
export const THRESHOLDS = {
  hit_rate_5: 0.5,
  mrr: 0.35,
  ndcg_10: 0.4,
  // A collapse floor on the dataset mean, not a quality bar: unlabelled HHEM
  // scores have no absolute meaning. Do not raise this into a target.
  faithfulness: 0.3,
  answer_relevance: 0.5,
  // Derived from measured run-to-run variance (mean - 3sd of the weaker dataset),
  // not chosen. Generation is noisy: citation_support_rate has sd 0.052 on book,
  // so a single run cannot resolve a change below ~0.10. Green here means no leg
  // of the pipeline died, never that the answer was good.
  citation_support_rate: 0.45,
  answer_rate: 0.75,
  citation_coverage: 0.6,
} as const

export type GateTone = "positive" | "caution" | "negative"

/** At the gate, within a quarter of it, or below: the one reading every eval view colours by. */
export function gateTone(v: number | null | undefined, threshold: number): GateTone | null {
  if (v == null) return null
  if (v >= threshold) return "positive"
  if (v >= threshold * 0.75) return "caution"
  return "negative"
}

/** Table cells mute a miss rather than redden it: a column of red reads as an outage. */
export function metricColor(v: number | null | undefined, threshold: number): string {
  const tone = gateTone(v, threshold)
  if (tone === null) return ""
  if (tone === "positive") return "font-semibold text-positive-fg"
  if (tone === "caution") return "font-semibold text-caution-fg"
  return "text-ink-2"
}

export function timeAgo(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return iso
  const mins = Math.round((now - then) / 60_000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 60) return `${days}d ago`
  return new Date(iso).toLocaleDateString()
}

export function isStale(iso: string, days = 14, now: number = Date.now()): boolean {
  const then = new Date(iso).getTime()
  return !Number.isNaN(then) && now - then > days * 86_400_000
}

// The arm of a strategy ablation that matches the shipped pipeline:
// rrf + rerank when measured, plain rrf otherwise.
export function shippedAblationArm(
  run: EvalRunFull,
): { label: string; arm: AblationArm } | null {
  const arms = run.ablation_metrics
  if (!arms) return null
  if (arms["rrf+rerank"]) return { label: "rrf+rerank", arm: arms["rrf+rerank"] }
  if (arms["rrf"]) return { label: "rrf", arm: arms["rrf"] }
  return null
}
