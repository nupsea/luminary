import { describe, it, expect } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { MarkdownRenderer } from "./MarkdownRenderer"
import { API_BASE } from "@/lib/config"

describe("MarkdownRenderer image resolution", () => {
  it("resolves relative image paths to the document asset endpoint when documentId is provided", () => {
    const md = "![RAG Architecture](images/horp_0101.png)"
    const html = renderToStaticMarkup(<MarkdownRenderer documentId="5a625e80-bbfa-497c">{md}</MarkdownRenderer>)

    expect(html).toContain(`src="${API_BASE}/documents/5a625e80-bbfa-497c/asset/images/horp_0101.png"`)
    expect(html).toContain('alt="RAG Architecture"')
  })

  it("leaves absolute http/https URLs untouched", () => {
    const md = "![Web](https://example.com/fig.png)\n\n![Other](http://example.org/photo.jpg)"
    const html = renderToStaticMarkup(<MarkdownRenderer documentId="doc-123">{md}</MarkdownRenderer>)

    expect(html).toContain('src="https://example.com/fig.png"')
    expect(html).toContain('src="http://example.org/photo.jpg"')
  })

  it("resolves __LUMINARY_IMG__ links to the local mirrored image endpoint", () => {
    const md = "![Mirrored](__LUMINARY_IMG__/doc-456/art.png)"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain(`src="${API_BASE}/images/local/doc-456/art.png"`)
  })

  it("keeps a blob: image source, and still blanks a blob: link and a javascript: image", () => {
    const md = "![Saved](blob:tauri://localhost/abc) [link](blob:tauri://localhost/abc) ![Bad](javascript:alert(1))"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain('src="blob:tauri://localhost/abc"')
    expect(html).toContain('<a href="">link</a>')
    expect(html).not.toContain("javascript:")
  })

  it("renders mathematical formulas with KaTeX", () => {
    const md = "$$\n\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{Q K^T}{\\sqrt{d_k}}\\right) V \\tag{1}\n$$"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain("katex")
    expect(html).toContain("katex-display")
  })

  it("applies [font-size:inherit] class so container zoom cascades to child prose", () => {
    const md = "Hello world paragraph"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain("[font-size:inherit]")
  })

  it("renders code blocks with pre and code tags without inline style pollution", () => {
    const md = "```python\nimport time\ns = time.start()\n```"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain("<pre")
    expect(html).toContain("<code")
    expect(html).toContain("hljs-keyword")
    expect(html).toContain("import")
    expect(html).toContain("time")
  })

  it("renders markdown sections in a unified prose container without fragmenting into stacked single-child wrappers", () => {
    const md = `## Heading 2

Paragraph one text.

### Heading 3

Paragraph two text.`
    const html = renderToStaticMarkup(<MarkdownRenderer reading>{md}</MarkdownRenderer>)

    // Verify it contains a single prose wrapper rather than multiple fragmented wrappers
    const proseMatches = html.match(/class="[^"]*prose[^"]*"/g)
    expect(proseMatches?.length).toBe(1)
    expect(html).toContain("<h2>Heading 2</h2>")
    expect(html).toContain("<p>Paragraph one text.</p>")
    expect(html).toContain("<h3>Heading 3</h3>")
    expect(html).toContain("<p>Paragraph two text.</p>")
  })

  it("renders note links as styled badges", () => {
    const md = "Reference: [[d67a222c-e161-45d6-9b65-90a6bb1015c|Attention Mechanism]]"
    const html = renderToStaticMarkup(<MarkdownRenderer>{md}</MarkdownRenderer>)

    expect(html).toContain("Attention Mechanism")
    // The id rides only in the copy-source attribute, never in visible text.
    expect(html.replace(/<[^>]*>/g, "")).not.toContain("d67a222c-e161-45d6-9b65-90a6bb1015c")
  })
})



describe("MarkdownRenderer bracket math", () => {
  // From a local model's Ask answer, which rendered as "Mean ((\mu))" and "[ f(x) = … ]".
  const answer = [
    "- **Mean (\\(\\mu\\))**: Central tendency of the data.",
    "- **Standard Deviation (\\(\\sigma\\))**: Spread about the mean.",
    "- Probability density function (PDF) for \\( x \\):",
    "  \\[",
    "  f(x) = \\frac{1}{\\sqrt{2\\pi}\\sigma} e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}",
    "  \\]",
  ].join("\n")
  const count = (html: string, cls: string) => html.match(new RegExp(`class="${cls}"`, "g"))?.length ?? 0

  it("renders a model's \\( \\) and \\[ \\] as KaTeX, display math as a block", () => {
    const html = renderToStaticMarkup(<MarkdownRenderer>{answer}</MarkdownRenderer>)

    expect(count(html, "katex")).toBe(4)
    expect(count(html, "katex-display")).toBe(1)
    expect(html).not.toContain("((")
  })

  it("leaves them as text where a person wrote them", () => {
    const html = renderToStaticMarkup(<MarkdownRenderer bracketMath={false}>{answer}</MarkdownRenderer>)

    expect(count(html, "katex")).toBe(0)
  })
})

describe("MarkdownRenderer broken math from converted books", () => {
  const count = (html: string, cls: string) => html.match(new RegExp(`class="${cls}"`, "g"))?.length ?? 0

  it("typesets a formula that lost its $$ opener and \\begin", () => {
    // From d2l, where the importer dropped `$$\begin{aligned}`.
    const md = "the chain rule gives\n\nb_t &= \\frac{\\partial f}{\\partial w_h}, \\\\\nc_t &= \\frac{\\partial f}{\\partial h_{t-1}},\\end{aligned}$$\n\nso that"
    const html = renderToStaticMarkup(<MarkdownRenderer bracketMath={false}>{md}</MarkdownRenderer>)

    expect(count(html, "katex-display")).toBe(1)
    expect(html).not.toContain("katex-error")
    expect(html).not.toContain("\\end{aligned}$$")
  })

  it("shows shell text whose dollars paired up as the text, not as red TeX", () => {
    // From DDIA: two shell variables on one line read as inline math.
    const md = "Run `db.find` with $match: { family: \"Sharks\" } },$ and then $x^2$."
    const html = renderToStaticMarkup(<MarkdownRenderer bracketMath={false}>{md}</MarkdownRenderer>)

    expect(html).not.toContain("katex-error")
    expect(html).toContain('$match: { family: &quot;Sharks&quot; } },$')
    expect(count(html, "katex")).toBe(1)
  })

  it("keeps the editor's line map: no rescue when source lines are tracked", () => {
    const md = "a &= b\\end{aligned}$$"
    const html = renderToStaticMarkup(<MarkdownRenderer bracketMath={false} trackSourceLines>{md}</MarkdownRenderer>)

    expect(count(html, "katex-display")).toBe(0)
  })
})

describe("MarkdownRenderer diagram size", () => {
  const diagram = (alt: string) =>
    renderToStaticMarkup(
      <MarkdownRenderer onSetImageSize={() => {}}>
        {`![${alt}](__LUMINARY_IMG__/notes/a.svg)\n<!-- luminary:excalidraw=__LUMINARY_IMG__/notes/a.excalidraw.json -->`}
      </MarkdownRenderer>,
    )

  it("draws a diagram at the size its markdown names, large when it names none", () => {
    expect(diagram("Diagram|small")).toContain("max-width:min(240px, 100%)")
    expect(diagram("Diagram|medium")).toContain("max-width:min(480px, 100%)")
    expect(diagram("Diagram")).toContain("max-width:min(800px, 100%)")
  })

  it("offers the sizes on a click where the note can be changed", () => {
    expect(diagram("Diagram|small")).toContain("Click to set display size")
  })
})
