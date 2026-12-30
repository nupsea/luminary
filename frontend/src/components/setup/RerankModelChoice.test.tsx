import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { RerankModelChoice } from "./RerankModelChoice"
import type { Component, RerankModelChoice as Choice } from "@/lib/setupApi"

function choice(model: Choice["model"], over: Partial<Choice>): Choice {
  return {
    model,
    repo_id: `org/${model}`,
    size_bytes: model === "accurate" ? 2190 * 1024 ** 2 : 128 * 1024 ** 2,
    trade_off: `${model} trade-off`,
    recommended: model === "standard",
    selected: false,
    installed: false,
    ...over,
  }
}

function html(choices: Choice[]) {
  const reranker = { id: "reranker", rerank_choices: choices } as Component
  const qc = new QueryClient()
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RerankModelChoice reranker={reranker} />
    </QueryClientProvider>,
  )
}

const used = "Used for answer ranking"

describe("RerankModelChoice", () => {
  it("marks the model that reranks, and offers the other with its download", () => {
    const out = html([
      choice("standard", { selected: true, installed: true }),
      choice("accurate", {}),
    ])
    expect(out.split(used)).toHaveLength(2)
    expect(out.indexOf(used)).toBeLessThan(out.indexOf("Accurate"))
    expect(out).toContain("Install and use (2.1 GB)")
  })

  it("keeps standard in use while the accurate model is not on disk", () => {
    // The backend reranks with standard until the chosen weights arrive.
    const out = html([
      choice("standard", { installed: true }),
      choice("accurate", { selected: true }),
    ])
    expect(out.split(used)).toHaveLength(2)
    expect(out.indexOf(used)).toBeLessThan(out.indexOf("Accurate"))
  })

  it("switches between two installed models without a download", () => {
    const out = html([
      choice("standard", { installed: true }),
      choice("accurate", { selected: true, installed: true }),
    ])
    expect(out).toContain("Use for answer ranking")
    expect(out).not.toContain("Install and use")
    expect(out.indexOf(used)).toBeGreaterThan(out.indexOf("Accurate"))
  })
})
