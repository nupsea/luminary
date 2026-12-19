import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import rehypeRaw from "rehype-raw"
import remarkGfm from "remark-gfm"
import { describe, expect, it } from "vitest"
import { keepEmphasisBesideMarks } from "./markFlanking"
import { applySearchTerm } from "./searchHighlight"

// The reader's parser chain: micromark + GFM, raw HTML for the marks.
function render(md: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeRaw] }, md),
  )
}

function mark(source: string, term: string): string {
  return keepEmphasisBesideMarks(applySearchTerm(source, term, "m"))
}

describe("keepEmphasisBesideMarks", () => {
  it.each([
    ["bold against a letter, marked on the bold word", "**alpha**beta", "alpha"],
    ["bold after a letter, marked on the bold word", "gamma**alpha**", "alpha"],
    ["bold between letters, marked on the bold word", "gamma**alpha**beta", "alpha"],
    ["single emphasis against a letter", "*alpha*beta", "alpha"],
    ["strikethrough against a letter", "~~alpha~~beta", "alpha"],
    ["mark ending inside the bold run", "**gammalpha**beta", "alpha"],
  ])("%s keeps its emphasis and shows no markers", (_name, source, term) => {
    const unmarked = render(source)
    expect(unmarked).not.toMatch(/[*~]/)

    const html = render(mark(source, term))
    expect(html).toContain(`>${term}<`)
    expect(html).not.toMatch(/[*~]/)
    expect(html).toMatch(/<(strong|em|del)>/)
  })

  it("fails the case it fixes without the helper", () => {
    expect(render(applySearchTerm("**alpha**beta", "alpha", "m"))).toContain("**")
  })

  it("leaves an opener alone when the mark sits on the word before it", () => {
    const marked = mark("gamma**alpha**", "gamma")
    expect(marked).toBe('<mark class="m">gamma</mark>**alpha**')
    expect(render(marked)).toContain("<strong>alpha</strong>")
  })

  it("returns text with no marks unchanged", () => {
    expect(keepEmphasisBesideMarks("**alpha**beta")).toBe("**alpha**beta")
  })

  it("keeps two marks in order around one run", () => {
    const marked = keepEmphasisBesideMarks(
      '<mark class="a">alpha</mark>**<mark class="b">beta</mark>**gamma',
    )
    const html = render(marked)
    expect(html).not.toContain("*")
    expect(html.indexOf('class="a"')).toBeLessThan(html.indexOf('class="b"'))
  })
})
