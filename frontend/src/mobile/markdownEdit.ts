/** A replacement in a note's text, and the selection to leave once it is made. */
export interface Edit {
  from: number
  to: number
  insert: string
  selStart: number
  selEnd: number
}

export type Inline = "bold" | "italic" | "code"
export type Block = "heading" | "bullet" | "numbered" | "task" | "quote"

const MARK: Record<Inline, string> = { bold: "*", italic: "*", code: "`" }
const WIDTH: Record<Inline, number> = { bold: 2, italic: 1, code: 1 }

// Any one prefix a line can carry; a new block kind replaces it rather than stacking.
export const PREFIX = /^(\s*)(#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )?/

function runOf(text: string, from: number, step: 1 | -1, ch: string): number {
  let n = 0
  while (text[from + n * step] === ch) n++
  return n
}

// A run of asterisks around the text: 1 or 3 is italic, 2 or 3 is bold.
function marked(kind: Inline, run: number): boolean {
  if (kind === "bold") return run >= 2
  if (kind === "italic") return run % 2 === 1
  return run >= 1
}

/** Wraps the selection in the marker, or unwraps it when the marker is already there. */
export function toggleInline(text: string, start: number, end: number, kind: Inline): Edit {
  const ch = MARK[kind]
  const n = WIDTH[kind]
  const selected = text.slice(start, end)
  const outside = Math.min(runOf(text, start - 1, -1, ch), runOf(text, end, 1, ch))
  if (marked(kind, outside)) {
    return { from: start - n, to: end + n, insert: selected, selStart: start - n, selEnd: end - n }
  }
  const inside = Math.min(runOf(selected, 0, 1, ch), runOf(selected, selected.length - 1, -1, ch))
  if (selected.length > 2 * inside && marked(kind, inside)) {
    const inner = selected.slice(n, -n)
    return { from: start, to: end, insert: inner, selStart: start, selEnd: start + inner.length }
  }
  const mark = ch.repeat(n)
  return { from: start, to: end, insert: mark + selected + mark, selStart: start + n, selEnd: end + n }
}

function prefixFor(kind: Block, index: number): string {
  if (kind === "heading") return "## "
  if (kind === "bullet") return "- "
  if (kind === "numbered") return `${index + 1}. `
  if (kind === "task") return "- [ ] "
  return "> "
}

function isKind(prefix: string, kind: Block): boolean {
  if (kind === "heading") return /^#{1,6} $/.test(prefix)
  if (kind === "bullet") return /^[-*+] $/.test(prefix)
  if (kind === "numbered") return /^\d+[.)] $/.test(prefix)
  if (kind === "task") return /^[-*+] \[[ xX]\] $/.test(prefix)
  return prefix === "> "
}

/**
 * Gives every line the selection touches the block's prefix, or takes it away when each one
 * already has it. A caret keeps its place in the line's text; a selection covers the lines.
 */
export function toggleBlock(text: string, start: number, end: number, kind: Block): Edit {
  const from = text.lastIndexOf("\n", start - 1) + 1
  const lineEnd = text.indexOf("\n", end)
  const to = lineEnd === -1 ? text.length : lineEnd
  const lines = text.slice(from, to).split("\n")
  const parsed = lines.map((line) => {
    const m = PREFIX.exec(line)!
    return { indent: m[1], prefix: m[2] ?? "", rest: line.slice(m[0].length) }
  })
  const off = parsed.every((p) => isKind(p.prefix, kind))
  const insert = parsed
    .map((p, i) => p.indent + (off ? "" : prefixFor(kind, i)) + p.rest)
    .join("\n")
  if (start !== end) return { from, to, insert, selStart: from, selEnd: from + insert.length }
  const caret = Math.max(from, start + insert.split("\n")[0].length - lines[0].length)
  return { from, to, insert, selStart: caret, selEnd: caret }
}

/** A link over the selection, with its address selected to be typed over. */
export function insertLink(text: string, start: number, end: number): Edit {
  const label = text.slice(start, end) || "link"
  const url = "https://"
  const insert = `[${label}](${url})`
  const at = start + label.length + 3
  return { from: start, to: end, insert, selStart: at, selEnd: at + url.length }
}

const ITEM = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) |> )(.*)$/

/**
 * Enter in a list item: the new line gets the item's marker, and Enter on an item left empty
 * ends the list instead, as notes apps do. Null where Enter is a plain newline.
 */
export function listBreak(text: string, start: number, end: number): Edit | null {
  if (start !== end) return null
  const lineStart = text.lastIndexOf("\n", start - 1) + 1
  const next = text.indexOf("\n", start)
  const lineEnd = next === -1 ? text.length : next
  const m = ITEM.exec(text.slice(lineStart, lineEnd))
  if (!m) return null
  const [, indent, marker, num, delim, rest] = m
  if (start < lineStart + indent.length + marker.length) return null
  if (!rest.trim()) return { from: lineStart, to: lineEnd, insert: "", selStart: lineStart, selEnd: lineStart }
  const carried = num ? `${Number(num) + 1}${delim} ` : marker.replace(/\[[xX]\]/, "[ ]")
  const insert = "\n" + indent + carried
  const at = start + insert.length
  return { from: start, to: start, insert, selStart: at, selEnd: at }
}

export function apply(text: string, edit: Edit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

const TASK = /^(\s*(?:[-*+]|\d+[.)]) \[)([ xX])\]/
const FENCE = /^\s*(```|~~~)/

/** The text with its nth task (counted as the page shows them, code blocks skipped) ticked or unticked. */
export function toggleTask(text: string, n: number): string | null {
  const lines = text.split("\n")
  let fenced = false
  let seen = 0
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) fenced = !fenced
    if (fenced) continue
    const m = TASK.exec(lines[i])
    if (!m) continue
    if (seen++ === n) {
      lines[i] = m[1] + (m[2] === " " ? "x" : " ") + lines[i].slice(m[1].length + 1)
      return lines.join("\n")
    }
  }
  return null
}
