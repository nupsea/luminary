import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { API_BASE } from "@/lib/config"

import type { DocumentFigure } from "@/lib/sectionFigures"

import type { SectionText } from "./cache"
import { withLocalImages } from "./images"
import { SectionFlow } from "./SectionFlow"

// The phone renders a section as SectionFlow does; an <img> naming the server is a 401 there.
function render(markdown: string, urls: Map<string, string>) {
  return renderToStaticMarkup(
    <MarkdownRenderer documentId="d1" bracketMath={false}>
      {withLocalImages(markdown, "d1", urls)}
    </MarkdownRenderer>,
  )
}

describe("a section's images on the phone", () => {
  const text =
    '![Saved](__LUMINARY_IMG__/d1/a.png) ![Mirrored](__LUMINARY_IMG__/d1/z.png) ![Asset](images/c.png "T") ' +
    '<img alt="Raw" src="images/r.png">'

  it("never names the server, whether or not the phone holds the image yet", () => {
    const html = render(text, new Map([["/images/local/d1/a.png", "blob:one"]]))
    expect(html).not.toContain(API_BASE)
    expect(html).toContain('src="blob:one"')
    for (const alt of ["Mirrored", "Asset"]) expect(html).toContain(`alt="${alt}"`)
  })

  it("names the server without the swap, which is what the phone must not render", () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer documentId="d1" bracketMath={false}>
        {text}
      </MarkdownRenderer>,
    )
    expect(html).toContain(`src="${API_BASE}/images/local/d1/z.png"`)
    expect(html).toContain(`src="${API_BASE}/documents/d1/asset/images/c.png"`)
  })
})

describe("a document's figures on the phone", () => {
  const section = (id: string, page: number): SectionText => ({
    section_id: id,
    heading: id,
    level: 1,
    section_order: 0,
    content: `Text of ${id}.`,
    content_source: "body",
    truncated: false,
    page_start: page,
    page_end: page,
  })
  const figure = (id: string, page: number, description: string | null): DocumentFigure => ({
    id,
    document_id: "d1",
    chunk_id: null,
    section_id: null,
    page,
    path: `images/d1/${id}.png`,
    width: 10,
    height: 10,
    content_hash: id,
    image_type: null,
    description,
    created_at: "2026-12-27T00:00:00Z",
  })

  it("draws a saved figure under its section, with its caption, from the phone's copy", () => {
    const html = renderToStaticMarkup(
      <SectionFlow
        documentId="d1"
        sections={[section("s1", 1), section("s2", 2)]}
        figures={[figure("a", 1, "A replication diagram"), figure("b", 0, null)]}
        imageUrls={new Map([["/images/a/raw", "blob:a"]])}
        goto={null}
        onPlace={() => {}}
      />,
    )
    expect(html).not.toContain(API_BASE)
    // Under the second section (page 2: its 0-based page 1), after that section's text.
    expect(html.indexOf('src="blob:a"')).toBeGreaterThan(html.indexOf("Text of s2."))
    expect(html).toContain("<figcaption")
    expect(html).toContain("A replication diagram")
    // Not saved yet: left out, not drawn from the server.
    expect(html.match(/<figure/g)).toHaveLength(1)
  })
})

