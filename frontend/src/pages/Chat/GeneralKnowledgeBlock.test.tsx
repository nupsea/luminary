import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { GeneralKnowledgeBlock } from "./GeneralKnowledgeBlock"

describe("GeneralKnowledgeBlock", () => {
  it("labels the part as outside the documents and carries no source chip", () => {
    const html = renderToStaticMarkup(
      <GeneralKnowledgeBlock text="Redshift keeps its own storage layer." wholeAnswer={false} />,
    )

    expect(html).toContain("Not from your documents")
    expect(html).toContain("Redshift keeps its own storage layer.")
    expect(html).not.toMatch(/p\.\d|citation|source-chip/i)
  })

  it("says the documents do not answer when the whole answer is outside them", () => {
    const html = renderToStaticMarkup(<GeneralKnowledgeBlock text="The Odyssey is an epic." wholeAnswer />)

    expect(html).toContain("Your documents do not answer this")
  })
})
