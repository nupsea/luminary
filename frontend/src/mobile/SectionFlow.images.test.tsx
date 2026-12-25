import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import { API_BASE } from "@/lib/config"

import { withLocalImages } from "./images"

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
