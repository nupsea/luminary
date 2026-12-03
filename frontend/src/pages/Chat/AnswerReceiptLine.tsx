// The receipt line under an answer.

import type { AnswerReceipt } from "./types"

export function AnswerReceiptLine({ receipt }: { receipt: AnswerReceipt }) {
  if (receipt.engine === "none") {
    return (
      <div className="mt-2 text-caption text-ink-2">
        Answered by Luminary · no model call · nothing left this machine
      </div>
    )
  }
  const local = receipt.engine === "local"
  // A null ttft means no model was called (a cached or pass-through answer). Showing
  // 0s there would read as "instant" for work that never happened.
  const timing =
    receipt.ttft_seconds !== null
      ? `first token ${receipt.ttft_seconds.toFixed(1)}s · ${receipt.total_seconds.toFixed(1)}s total`
      : `${receipt.total_seconds.toFixed(1)}s total · no model call`
  // The budget reason is only worth surfacing when something narrowed it; the
  // default carries no decision the reader needs to know about.
  const narrowed =
    receipt.context_budget_reason && !receipt.context_budget_reason.startsWith("default")
      ? receipt.context_budget_reason
      : null
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-2">
      <span className={local ? "text-positive-fg" : "text-info-fg"}>
        {local ? "Ran on this machine" : "Sent to the cloud"}
      </span>
      <span>·</span>
      <span className="font-mono">{receipt.model}</span>
      <span>·</span>
      <span>{timing}</span>
      {receipt.passages_sent !== null && (
        <>
          <span>·</span>
          <span>
            {local
              ? `${receipt.passages_sent} passage${receipt.passages_sent === 1 ? "" : "s"} used`
              : `${receipt.passages_sent} passage${receipt.passages_sent === 1 ? "" : "s"} sent`}
          </span>
        </>
      )}
      {narrowed && (
        <>
          <span>·</span>
          <span className="text-caution-fg">
            context narrowed: {narrowed}
          </span>
        </>
      )}
    </div>
  )
}
