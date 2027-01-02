import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TransparencyPanel } from "./TransparencyPanel"

const panel = (confidence_level: string, strategy_used: string) =>
  renderToStaticMarkup(
    <TransparencyPanel
      transparency={{ confidence_level, strategy_used, chunk_count: 0, section_count: 0, augmented: false }}
    />,
  )

describe("TransparencyPanel", () => {
  it("names the summary and rates nothing when no passages were judged", () => {
    const html = panel("unknown", "executive_summary")
    expect(html).toContain("From the document summary")
    expect(html).not.toContain("confidence")
  })

  it("rates an answer drawn from passages", () => {
    expect(panel("high", "hybrid_retrieval")).toContain("high confidence")
  })
})
