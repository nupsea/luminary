/**
 * The phone's note body: one surface that is read and written (#653). Markdown renders as it
 * is written, through the desktop's live preview, and a line shows its markers only while the
 * caret is on it; with the keyboard down the whole note is rendered. The bar's formatting, a
 * list's next item and undo are the phone's own, on the editor's text.
 */

import { history, historyKeymap, defaultKeymap, redo, undo } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language"
import { EditorState, Prec, type Extension } from "@codemirror/state"
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view"
import { tags as t } from "@lezer/highlight"

import { noteDateField } from "@/components/notes/dateField"
import { liveMarkdown } from "@/components/notes/liveMarkdown"
import { lineIsBeingEdited } from "@/components/notes/liveMarkdownRules"
import { mdHighlight } from "@/components/notes/markdownHighlight"
import { mathSource } from "@/components/notes/mathSource"

import { withLocalImages } from "./images"
import { linkAction } from "./links"
import { listBreak, type Edit } from "./markdownEdit"

export type MakeEdit = (text: string, start: number, end: number) => Edit

/** Applies an edit of the bar's to the selection, as one step to undo, and keeps the keyboard up. */
export function runEdit(view: EditorView, make: MakeEdit): void {
  const { from, to } = view.state.selection.main
  const e = make(view.state.doc.toString(), from, to)
  view.dispatch({
    changes: { from: e.from, to: e.to, insert: e.insert },
    selection: { anchor: e.selStart, head: e.selEnd },
    scrollIntoView: true,
    userEvent: "input.format",
  })
  view.focus()
}

/** Return in a list: its next item, or the end of the list after an empty one. */
export function continueList(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  const e = listBreak(view.state.doc.toString(), from, to)
  if (!e) return false
  view.dispatch({
    changes: { from: e.from, to: e.to, insert: e.insert },
    selection: { anchor: e.selStart, head: e.selEnd },
    scrollIntoView: true,
    userEvent: "input",
  })
  return true
}

export function undoEdit(view: EditorView): boolean {
  return undo(view)
}

export function redoEdit(view: EditorView): boolean {
  return redo(view)
}

/**
 * The address of the link at *pos* while it is drawn as a link, or null. A link whose line is
 * being written shows its source, and a tap there places the caret like anywhere else.
 */
export function renderedLinkAt(state: EditorState, pos: number, focused: boolean): string | null {
  const line = state.doc.lineAt(pos)
  if (focused && lineIsBeingEdited(state.selection.ranges, line.from, line.to)) return null
  for (let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === "Link" || node.name === "Autolink") {
      const url = node.getChild("URL")
      return url ? state.sliceDoc(url.from, url.to) : null
    }
    if (node.name === "URL") return state.sliceDoc(node.from, node.to)
  }
  return null
}

export interface LiveNoteOptions {
  placeholder: string
  onChange: (text: string) => void
  onFocusChange: (focused: boolean) => void
  /** A web or mail address to give the phone's browser. */
  onOpenLink: (url: string) => void
  /**
   * The phone's saved copy of each note image, by server path (images.ts). Read each time a
   * block is drawn: send `redrawImages` when it changes.
   */
  imageUrls?: () => ReadonlyMap<string, string>
}

const NONE: ReadonlyMap<string, string> = new Map()

/** Everything the phone's note body is built from, in one place so a test builds the same. */
export function liveNoteExtensions(options: LiveNoteOptions): Extension[] {
  return [
    history(),
    EditorView.lineWrapping,
    // Its own Enter is replaced by the phone's list rule below.
    markdown({ base: markdownLanguage, addKeymap: false }),
    // The live preview hides the markers; these give the text its look, as on the desktop.
    syntaxHighlighting(mdHighlight),
    syntaxHighlighting(phoneLinks),
    mathSource(),
    noteDateField({ touch: true }),
    liveMarkdown({
      revealOnFocusOnly: true,
      blockTools: false,
      // An <img> cannot carry the phone's token: a note's images are drawn from the phone's copies.
      showImages: (md) => withLocalImages(md, null, options.imageUrls?.() ?? NONE),
    }),
    cmPlaceholder(options.placeholder),
    Prec.high(keymap.of([{ key: "Enter", run: continueList }])),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    // CodeMirror turns these off for code; a note is prose, so the keyboard's help stays.
    EditorView.contentAttributes.of({
      "aria-label": "Note",
      autocapitalize: "sentences",
      autocorrect: "on",
      spellcheck: "true",
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) options.onChange(update.state.doc.toString())
      if (update.focusChanged) options.onFocusChange(update.view.hasFocus)
    }),
    EditorView.domEventHandlers({
      // A tapped link opens, as the rendered note's did; CodeMirror would place the caret in it.
      mousedown(event, view) {
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
        const href = pos === null ? null : renderedLinkAt(view.state, pos, view.hasFocus)
        if (!href) return false
        event.preventDefault()
        if (linkAction(href, location.href) === "open") options.onOpenLink(new URL(href, location.href).href)
        return true
      },
    }),
    phoneTheme,
  ]
}

/** A phone has no hover to show a link, so a link's text is underlined. */
const phoneLinks = HighlightStyle.define([
  { tag: t.link, textDecoration: "underline", textDecorationColor: "hsl(var(--lum-brand) / 0.5)" },
])

const phoneTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "inherit" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overscrollBehavior: "contain" },
  // minWidth 0: a flex item is never narrower than its widest child, so a long code line
  // widened the whole note past the screen; now its own block scrolls sideways.
  ".cm-content": { padding: "0.75rem 1.25rem 2rem", caretColor: "hsl(var(--lum-ink-1))", minWidth: "0" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "hsl(var(--lum-ink-3))" },
})
