import katex from "katex"
import type { Element, ElementContent, Root } from "hast"
import { mapProse } from "@/lib/bracketMath"
import { classes } from "@/lib/copySource"

/**
 * Converted books lose display-math openers: a paragraph ends in
 * `\end{aligned}$$` with no `$$` before it, sometimes with no `\begin` either,
 * or holds a bare `\begin{aligned} … \end{aligned}` with no dollars at all.
 * remark-math then shows the TeX as text. Such a paragraph becomes a `$$`
 * block of its own. Only paragraphs that are TeX from end to end are touched.
 */

// Environments whose missing `\begin` can be put back: KaTeX renders each in display math.
const OPENABLE = new Set([
  "aligned", "align", "align*", "gathered", "gather", "gather*", "split",
  "equation", "equation*", "cases", "array", "matrix", "pmatrix", "bmatrix",
  "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
])
const BEGIN = /\\begin\{([A-Za-z*]+)\}/g
const END = /\\end\{([A-Za-z*]+)\}/g
// A list, heading, quote or table line is not a formula.
const BLOCK_START = /^\s*(?:[-*+]\s|\d+[.)]\s|#|>|\|)/
const PARAGRAPH_BREAK = /(\n[ \t]*\n)/

/** Wraps paragraphs of display math that lost their `$$` opener. */
export function rescueOrphanMath(markdown: string): string {
  if (!markdown.includes("\\end{") && !markdown.includes("$$")) return markdown
  return mapProse(markdown, (prose) =>
    prose.split(PARAGRAPH_BREAK).map((part, i) => (i % 2 ? part : rescueParagraph(part))).join(""),
  )
}

function dedent(lines: string[]): string[] {
  const widths = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length)
  const cut = Math.min(...widths)
  return lines.map((l) => l.slice(cut))
}

function names(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[1])
}

// Four plain words in a row, once commands and braced text are gone, is prose.
function hasProse(tex: string): boolean {
  let bare = tex.replace(/\\[A-Za-z]+\*?/g, " ")
  for (let prev = ""; prev !== bare; ) [prev, bare] = [bare, bare.replace(/\{[^{}]*\}/g, " ")]
  return /\b[A-Za-z]{2,}(?:[ \t]+[A-Za-z]{2,}){3}\b/.test(bare)
}

function rescueParagraph(paragraph: string): string {
  const [, lead = "", core, trail = ""] = /^(\s*\n)?([\s\S]*?)(\n\s*)?$/.exec(paragraph)!
  const text = core.trim()
  if (!text || BLOCK_START.test(text)) return paragraph
  const indent = /^[ \t]*/.exec(core)![0]
  let body: string
  if (text.endsWith("$$")) {
    // One `$$`, at the end, and no other dollar: a closer with no opener.
    if (text.indexOf("$") !== text.length - 2 || !/\\[A-Za-z]/.test(text)) return paragraph
    body = core.trimEnd().slice(0, -2)
  } else if (!text.includes("$") && text.startsWith("\\begin{") && /\\end\{[A-Za-z*]+\}[.,;]?$/.test(text)) {
    // Indented four spaces, a bare environment is a code sample.
    const env = /^\\begin\{([A-Za-z*]+)\}/.exec(text)![1]
    if (indent.length >= 4 || !OPENABLE.has(env)) return paragraph
    body = core.trimEnd()
  } else {
    return paragraph
  }
  if (hasProse(body)) return paragraph
  const begins = names(body, BEGIN)
  const ends = names(body, END)
  if (ends.length < begins.length) return paragraph
  const unopened = ends.slice(0, ends.length - begins.length)
  if (unopened.length > 1 || unopened.some((env) => !OPENABLE.has(env))) return paragraph
  const lines = dedent(body.split("\n"))
  if (unopened.length) lines.unshift(`\\begin{${unopened[0]}}`)
  // Four spaces would make the fence itself indented code.
  const fence = indent.length >= 4 ? "" : indent
  return `${lead}${fence}$$\n${lines.map((l) => fence + l).join("\n")}\n${fence}$$${trail}`
}

type KatexParse = (tex: string, options: katex.KatexOptions) => unknown

/** True if KaTeX can typeset `tex` as inline math. */
export function katexParses(tex: string): boolean {
  const parse = (katex as unknown as { __parse?: KatexParse }).__parse
  try {
    if (parse) parse(tex, { strict: "ignore" })
    else katex.renderToString(tex, { throwOnError: true, strict: "ignore" })
    return true
  } catch {
    return false
  }
}

function text(node: ElementContent): string {
  if (node.type === "text") return node.value
  return node.type === "element" ? node.children.map(text).join("") : ""
}

/**
 * Rehype plugin, before rehype-katex. Dollars in shell commands and prices pair
 * up as inline math KaTeX cannot read, which it shows as red TeX; those spans
 * go back to the text they were written as. Display math keeps KaTeX's error.
 */
export function rehypeInlineMathOrText() {
  const visit = (node: Root | Element) => {
    node.children = node.children.map((child) => {
      if (child.type !== "element") return child
      if (child.tagName === "code" && classes(child).includes("math-inline")) {
        const tex = text(child)
        return katexParses(tex) ? child : { type: "text", value: `$${tex}$` }
      }
      visit(child)
      return child
    })
  }
  return visit
}
