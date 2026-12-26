import { HighlightStyle } from "@codemirror/language"
import { tags as t } from "@lezer/highlight"

/**
 * How a note's Markdown looks in an editor: headings sized, emphasis set, links coloured. The live
 * preview hides the markers and leaves the text to this, on the desktop and the phone alike.
 */
export const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.45em", fontWeight: "700" },
  { tag: t.heading2, fontSize: "1.25em", fontWeight: "600" },
  { tag: t.heading3, fontSize: "1.12em", fontWeight: "600" },
  { tag: t.heading, fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "hsl(var(--primary))" },
  { tag: t.url, color: "hsl(var(--primary))", textDecoration: "underline" },
  { tag: t.monospace, color: "hsl(var(--primary))", fontFamily: "var(--font-mono)", fontSize: "0.92em" },
  { tag: t.quote, color: "hsl(var(--muted-foreground))", fontStyle: "italic" },
  { tag: t.meta, color: "hsl(var(--muted-foreground))" },
  { tag: t.processingInstruction, color: "hsl(var(--muted-foreground))" },
  { tag: t.labelName, color: "hsl(var(--primary))" },
])
