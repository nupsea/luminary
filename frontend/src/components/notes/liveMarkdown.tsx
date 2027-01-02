/**
 * Live markdown: the editor renders as it is written, for a surface with no
 * room for a preview beside it.
 *
 * Inline markers hide on every line but the one the cursor is on. Blocks --
 * code, tables, images, math -- are drawn by `MarkdownRenderer`, the same
 * component the preview uses, so the editor and the preview cannot disagree
 * about what a note looks like. Putting the cursor in a block gives its source
 * back.
 */

import { useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { syntaxTree } from "@codemirror/language"
import { Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state"
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from "@codemirror/view"
import katex from "katex"
import { Check, ChevronDown, ChevronUp, Copy, Highlighter, Pencil, PenTool, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { MarkdownRenderer } from "@/components/MarkdownRenderer"
import {
  annotationTarget,
  findMarkdownImage,
  isAnnotatedImage,
  soleBlockImageSrc,
  type AnnotationTarget,
  type ExcalidrawNoteDiagramRef,
  type ImageSize,
} from "@/lib/noteDiagrams"
import { mathRanges } from "./mathSource"
import { ImageSizeButtons } from "./ImageSizeButtons"
import { moveBlockOrLineSpec, setImageSizeInMarkdown } from "./markdownEditorCommands"
import { apiBaseUrl } from "@/lib/apiClient"
import { cn } from "@/lib/utils"
import { IconButton } from "@/components/ui/button"

const BLOCK_TOOL = "size-6 [&_svg]:size-3"

import {
  caretInTableRow,
  clickedSourceLine,
  columnOffset,
  firstEditableLine,
  hidesBlock,
  hidesMark,
  isDelimitedBlock,
  isImageBlock,
  isImageOnlyParagraph,
  lineIsBeingEdited,
  rendersAsBlock,
  type TextRange,
} from "./liveMarkdownRules"

const hiddenMark = Decoration.replace({})
const hiddenBlock = Decoration.replace({ block: true })
const quoteLine = Decoration.line({ class: "cm-md-quote" })
const codeLine = Decoration.line({ class: "cm-md-code" })
const fenceLine = Decoration.line({ class: "cm-md-fence" })
const tableLine = Decoration.line({ class: "cm-md-table-line" })
const orderedMark = Decoration.mark({ class: "cm-md-ordered-mark" })
/** A task item, bulleted or numbered: indent, marker, the gap after it, the box's mark, trailing space. */
const TASK_LINE = /^(\s*)([-*+]|\d+[.)])(\s+)\[([ xX])\](\s*)/

class BulletWidget extends WidgetType {
  readonly level: number

  constructor(level: number) {
    super()
    this.level = level
  }

  eq(other: BulletWidget): boolean {
    return this.level === other.level
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span")
    const lvl = Math.min(this.level, 2)
    span.className = `cm-md-bullet cm-md-bullet-l${lvl}`
    span.textContent = lvl === 0 ? "•" : lvl === 1 ? "◦" : "▪"
    span.setAttribute("aria-hidden", "true")
    return span
  }

  ignoreEvent(): boolean {
    return false
  }
}

class TaskWidget extends WidgetType {
  readonly checked: boolean
  readonly taskPos: number

  constructor(checked: boolean, taskPos: number) {
    super()
    this.checked = checked
    this.taskPos = taskPos
  }

  eq(other: TaskWidget): boolean {
    return this.checked === other.checked && this.taskPos === other.taskPos
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span")
    wrap.className = `cm-md-task-widget ${this.checked ? "cm-md-task-checked" : ""}`
    const input = document.createElement("input")
    input.type = "checkbox"
    input.checked = this.checked
    input.className = "cm-md-task-checkbox"
    input.setAttribute("aria-label", this.checked ? "Completed task" : "Incomplete task")
    input.addEventListener("mousedown", (e) => e.stopPropagation())
    input.addEventListener("change", (e) => {
      e.stopPropagation()
      const line = view.state.doc.lineAt(this.taskPos)
      const m = line.text.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/)
      if (m) {
        const charPos = line.from + m[1].length
        const nextChar = this.checked ? " " : "x"
        view.dispatch({
          changes: { from: charPos, to: charPos + 1, insert: nextChar },
        })
      }
    })
    wrap.appendChild(input)
    return wrap
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "click" || event.type === "change"
  }
}

/** The sidecar an excalidraw diagram is paired with; the renderer needs both. */
const EXCALIDRAW_COMMENT = /^<!-- luminary:excalidraw=.+ -->$/

export interface LiveMarkdownOptions {
  /** Gives a rendered diagram the same edit button the preview has. */
  onEditDiagram?: (diagram: ExcalidrawNoteDiagramRef) => void
  /** Opens a note image, annotated or not, or a diagram in the Excalidraw editor. */
  onAnnotateImage?: (target: AnnotationTarget) => void
  /** Handler to open a linked note when clicked. */
  onNoteLinkClick?: (noteId: string) => void
  /**
   * Source shows only while the editor has the focus: an unfocused note is all rendered, where
   * otherwise the line the caret was left on keeps its markers. For a surface that is read
   * as often as written, the phone's.
   */
  revealOnFocusOnly?: boolean
  /** The move, edit, copy and delete tools over a rendered block, shown on hover (default on). */
  blockTools?: boolean
  /**
   * A rendered block's text as drawn, for a surface whose images live somewhere other than the
   * server: the phone points each at the copy it saved. The note's text is not changed. Send
   * `redrawImages` when what it returns changes.
   */
  showImages?: (markdown: string) => string
}

/** Draw the rendered blocks again, after what `showImages` returns has changed. */
export const redrawImages = StateEffect.define<null>()

/** The editor gained (true) or lost the focus; a view sends it, and a test may. */
export const setFocused = StateEffect.define<boolean>()

/** Whether the editor has the focus, for `revealOnFocusOnly`; a new view has not. */
const focusedField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setFocused)) value = effect.value
    return value
  },
})

class NoteLinkWidget extends WidgetType {
  readonly id: string
  readonly text: string
  readonly onOpenNote?: (id: string) => void

  constructor(id: string, text: string, onOpenNote?: (id: string) => void) {
    super()
    this.id = id
    this.text = text
    this.onOpenNote = onOpenNote
  }

  eq(other: NoteLinkWidget): boolean {
    return this.id === other.id && this.text === other.text
  }

  toDOM(): HTMLElement {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = "cm-md-note-link-pill"
    btn.setAttribute("title", `Open note: ${this.text}`)
    btn.setAttribute("aria-label", `Linked note: ${this.text}`)

    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    icon.setAttribute("viewBox", "0 0 24 24")
    icon.setAttribute("width", "12")
    icon.setAttribute("height", "12")
    icon.setAttribute("fill", "none")
    icon.setAttribute("stroke", "currentColor")
    icon.setAttribute("stroke-width", "2")
    icon.setAttribute("stroke-linecap", "round")
    icon.setAttribute("stroke-linejoin", "round")
    icon.setAttribute("class", "cm-md-note-link-icon")
    icon.innerHTML = `<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>`

    const label = document.createElement("span")
    label.className = "cm-md-note-link-text"
    label.textContent = this.text

    btn.appendChild(icon)
    btn.appendChild(label)

    btn.addEventListener("mousedown", (e) => {
      e.stopPropagation()
    })

    btn.addEventListener("click", (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.onOpenNote?.(this.id)
    })

    return btn
  }

  ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "click"
  }
}

class InlineMathWidget extends WidgetType {
  readonly tex: string

  constructor(tex: string) {
    super()
    this.tex = tex
  }

  eq(other: InlineMathWidget): boolean {
    return this.tex === other.tex
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span")
    span.className = "cm-md-inline-math"
    span.innerHTML = katex.renderToString(this.tex, { throwOnError: false })
    return span
  }

  // A click places the caret, which gives the line its source back.
  ignoreEvent(): boolean {
    return false
  }
}

function forceEditorMeasure(view: EditorView) {
  // Force layout re-measurement in CodeMirror when external assets (like images) finish loading
  // @ts-expect-error CodeMirror internal viewState
  if (view.viewState) {
    // @ts-expect-error CodeMirror internal viewState
    view.viewState.mustMeasureContent = true
  }
  view.requestMeasure()
}

// eslint-disable-next-line react-refresh/only-export-components
function RenderedBlockContent({
  source,
  shown,
  delimited,
  view,
  host,
  tools,
  onEditDiagram,
  onAnnotateImage,
  onNoteLinkClick,
}: {
  source: string
  /** The text drawn: `source` with its images pointed where `showImages` says. */
  shown: string
  delimited: boolean
  view: EditorView
  host: HTMLElement
  tools: boolean
  onEditDiagram?: (diagram: ExcalidrawNoteDiagramRef) => void
  onAnnotateImage?: (target: AnnotationTarget) => void
  onNoteLinkClick?: (noteId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const from = view.posAtDOM(host)
  const firstLine = view.state.doc.lineAt(from)
  const lines = source.split("\n").length
  const endLine = view.state.doc.line(Math.min(firstLine.number + lines - 1, view.state.doc.lines))
  const isSelected =
    !view.state.selection.main.empty &&
    view.state.selection.main.from <= firstLine.from &&
    view.state.selection.main.to >= endLine.to

  const handleMove = (dir: -1 | 1) => {
    const blockPos = view.posAtDOM(host)
    // Anchor at the target block to ensure correct block movement even if editor was focused elsewhere
    const stateWithPos = view.state.update({ selection: { anchor: blockPos } }).state
    const spec = moveBlockOrLineSpec(stateWithPos, dir)
    if (spec) {
      view.dispatch(spec)
      view.focus()
    }
  }

  const handleEdit = () => {
    const blockPos = view.posAtDOM(host)
    const line = view.state.doc.lineAt(blockPos)
    const offset = firstEditableLine(delimited)
    const targetLine = view.state.doc.line(Math.min(line.number + offset, view.state.doc.lines))
    view.dispatch({ selection: { anchor: targetLine.to } })
    view.focus()
  }

  const setImageSize = (src: string, size: ImageSize) => {
    const startLine = view.state.doc.lineAt(view.posAtDOM(host))
    const lastLine = view.state.doc.line(Math.min(startLine.number + lines - 1, view.state.doc.lines))
    const newBlockText = setImageSizeInMarkdown(source, src, size, apiBaseUrl())
    if (newBlockText === source) return
    view.dispatch({ changes: { from: startLine.from, to: lastLine.to, insert: newBlockText } })
    view.focus()
  }

  const annotateImage = (src: string) => {
    const target = onAnnotateImage && annotationTarget(source, src, apiBaseUrl())
    if (!target) return
    const base = view.posAtDOM(host)
    onAnnotateImage({ ...target, start: target.start + base, end: target.end + base })
  }
  // The block's own image gets its drawing action in this toolbar, so the figure needs no Edit button.
  const blockSrc = soleBlockImageSrc(source)
  const blockTarget = blockSrc && onAnnotateImage ? annotationTarget(source, blockSrc) : null
  const sizedImage = blockSrc && isImageBlock(source) ? findMarkdownImage(source, blockSrc) : null
  const blockAction =
    blockTarget === null
      ? null
      : !("scenePath" in blockTarget)
        ? { title: "Annotate image", Icon: Highlighter }
        : isAnnotatedImage(blockTarget)
          ? { title: "Edit annotations", Icon: Highlighter }
          : { title: "Edit diagram", Icon: PenTool }

  const handleCopy = () => {
    void navigator.clipboard.writeText(source)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
    toast.success("Block markdown copied")
  }

  const handleDelete = () => {
    const blockPos = view.posAtDOM(host)
    const startLine = view.state.doc.lineAt(blockPos)
    const lineCount = source.split("\n").length
    const lastLine = view.state.doc.line(Math.min(startLine.number + lineCount - 1, view.state.doc.lines))
    let deleteFrom = startLine.from
    let deleteTo = lastLine.to
    if (lastLine.number < view.state.doc.lines) {
      deleteTo = view.state.doc.line(lastLine.number + 1).from
    } else if (startLine.number > 1) {
      deleteFrom = view.state.doc.line(startLine.number - 1).to
    }
    view.dispatch({ changes: { from: deleteFrom, to: deleteTo, insert: "" } })
    view.focus()
  }

  return (
    <div
      className={cn(
        "relative rounded-lg transition-all duration-150",
        isSelected && "ring-2 ring-focus ring-offset-2 ring-offset-canvas",
      )}
    >
      {tools && <div
        className={cn(
          "not-prose absolute -top-3 right-2 z-20 flex items-center gap-0.5 rounded-md border border-hairline bg-raised/95 px-1 py-0.5 shadow-sm backdrop-blur-sm transition-opacity duration-150",
          isSelected ? "opacity-100" : "opacity-0 focus-within:opacity-100 group-hover/md-block:opacity-100",
        )}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Native titles: Radix tooltips would portal out of the editor's widget. */}
        <IconButton label="Move block up (Alt+Up)" tooltip={false} title="Move block up (Alt+Up)" onClick={() => handleMove(-1)} className={BLOCK_TOOL}>
          <ChevronUp />
        </IconButton>
        <IconButton label="Move block down (Alt+Down)" tooltip={false} title="Move block down (Alt+Down)" onClick={() => handleMove(1)} className={BLOCK_TOOL}>
          <ChevronDown />
        </IconButton>
        <div aria-hidden className="mx-0.5 h-3 w-px bg-hairline" />
        {sizedImage && (
          <ImageSizeButtons alt={sizedImage.alt} className={BLOCK_TOOL} onSetSize={(size) => setImageSize(sizedImage.url, size)} />
        )}
        {/* An image's or a drawing's source is a link: a pencil beside its drawing tool read as a second pen. */}
        {!blockSrc && (
          <IconButton label="Edit markdown source" tooltip={false} title="Edit markdown source" onClick={handleEdit} className={BLOCK_TOOL}>
            <Pencil />
          </IconButton>
        )}
        {blockSrc && blockAction && (
          <IconButton label={blockAction.title} tooltip={false} title={blockAction.title} onClick={() => annotateImage(blockSrc)} className={BLOCK_TOOL}>
            <blockAction.Icon />
          </IconButton>
        )}
        <IconButton label="Copy markdown" tooltip={false} title="Copy markdown" onClick={handleCopy} className={BLOCK_TOOL}>
          {copied ? <Check className="text-positive" /> : <Copy />}
        </IconButton>
        <IconButton label="Delete block" tooltip={false} title="Delete block" onClick={handleDelete} className={cn(BLOCK_TOOL, "hover:text-danger")}>
          <Trash2 />
        </IconButton>
      </div>}

      <MarkdownRenderer
        reading={false}
        bracketMath={false}
        className="[&_.prose]:my-0 [&_figure]:my-1.5 [&_img]:my-1"
        onNoteLinkClick={onNoteLinkClick}
        onImageLoad={() => {
          forceEditorMeasure(view)
        }}
        onEditExcalidrawDiagram={
          onEditDiagram && !blockAction
            ? (diagram) => {
                const base = view.posAtDOM(host)
                onEditDiagram({ ...diagram, start: diagram.start + base, end: diagram.end + base })
              }
            : undefined
        }
        onAnnotateImage={onAnnotateImage && annotateImage}
        onSetImageSize={tools ? setImageSize : undefined}
      >
        {shown}
      </MarkdownRenderer>
    </div>
  )
}

/** No margin utilities: see the `.cm-md-block` rule in liveThemeSpec. */
export const BLOCK_HOST_CLASS = "cm-md-block group/md-block relative"

class RenderedBlock extends WidgetType {
  private root: Root | null = null
  private endDrag: (() => void) | null = null
  private observer: ResizeObserver | null = null
  readonly source: string
  readonly shown: string
  readonly delimited: boolean
  private readonly options: LiveMarkdownOptions

  constructor(source: string, delimited: boolean, options: LiveMarkdownOptions = {}) {
    super()
    this.source = source
    this.shown = options.showImages ? options.showImages(source) : source
    this.delimited = delimited
    this.options = options
  }

  get estimatedHeight(): number {
    if (isImageOnlyParagraph(this.source)) return 320
    if (this.source.includes("<!-- luminary:excalidraw=")) return 380
    if (this.delimited && this.source.startsWith("$$")) return 80
    const lines = this.source.split("\n").length
    return Math.max(lines * 28, 60)
  }

  eq(other: RenderedBlock) {
    return other.source === this.source && other.shown === this.shown && other.delimited === this.delimited
  }

  toDOM(view: EditorView) {
    const host = document.createElement("div")
    host.className = BLOCK_HOST_CLASS
    this.root = createRoot(host)
    this.root.render(
      <RenderedBlockContent
        source={this.source}
        shown={this.shown}
        delimited={this.delimited}
        view={view}
        host={host}
        tools={this.options.blockTools !== false}
        onEditDiagram={this.options.onEditDiagram}
        onAnnotateImage={this.options.onAnnotateImage}
        onNoteLinkClick={this.options.onNoteLinkClick}
      />,
    )
    // The renderer paints after this returns, and an image finishes later
    // still. Force CodeMirror to refresh its height map when the block settles.
    const observer = new ResizeObserver(() => {
      // @ts-expect-error CodeMirror internal viewState
      if (view.viewState) view.viewState.mustMeasureContent = true
      view.requestMeasure()
    })
    observer.observe(host)
    this.observer = observer

    // Clicking a rendered block is how its source comes back, and the caret has
    // to land on the line that was clicked: at the block's start instead, the
    // first keystroke goes in front of the block and destroys it.
    host.addEventListener("mousedown", (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest("button, a, input, select, textarea")) return

      const from = view.posAtDOM(host)
      const firstLine = view.state.doc.lineAt(from)
      const lines = this.source.split("\n").length
      const endLine = view.state.doc.line(Math.min(firstLine.number + lines - 1, view.state.doc.lines))

      // If clicking an image block: select the entire block as a unit so user can delete or navigate smoothly!
      if (isImageBlock(this.source)) {
        event.preventDefault()
        view.focus()
        if (event.shiftKey) {
          view.dispatch({
            selection: { anchor: view.state.selection.main.anchor, head: endLine.to },
          })
          return
        }
        view.dispatch({
          selection: { anchor: firstLine.from, head: endLine.to },
        })
        return
      }

      event.preventDefault()
      const anchor = this.caretFor(view, host, event, target)
      if (anchor === null) return
      view.focus()
      if (event.shiftKey) {
        view.dispatch({ selection: { anchor: view.state.selection.main.anchor, head: anchor } })
        return
      }
      view.dispatch({ selection: { anchor } })
      this.startDrag(view, anchor, event)
    })

    host.addEventListener("dblclick", (event) => {
      const target = event.target as HTMLElement | null
      if (target?.closest("button, a, input, select, textarea")) return
      if (isImageBlock(this.source)) {
        event.preventDefault()
        const from = view.posAtDOM(host)
        const firstLine = view.state.doc.lineAt(from)
        view.focus()
        view.dispatch({ selection: { anchor: Math.min(firstLine.from + 2, firstLine.to) } })
      }
    })
    return host
  }

  /**
   * `ignoreEvent` hides a drag that starts on a widget from CodeMirror's own
   * selection tracking; this replicates it. One dispatch per frame, with a movement threshold.
   */
  private startDrag(view: EditorView, anchor: number, startEvent: MouseEvent) {
    this.endDrag?.()
    let frame = 0
    let pending: { x: number; y: number } | null = null
    let dragging = false

    const flush = () => {
      frame = 0
      if (!pending) return
      const head = view.posAtCoords(pending)
      pending = null
      if (head !== null) view.dispatch({ selection: { anchor, head } })
    }

    const onMove = (event: MouseEvent) => {
      const dx = event.clientX - startEvent.clientX
      const dy = event.clientY - startEvent.clientY
      if (!dragging && Math.sqrt(dx * dx + dy * dy) < 6) return
      dragging = true
      pending = { x: event.clientX, y: event.clientY }
      if (!frame) frame = requestAnimationFrame(flush)
    }

    const onUp = () => this.endDrag?.()

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp, { capture: true })
    window.addEventListener("blur", onUp)

    this.endDrag = () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp, { capture: true })
      window.removeEventListener("blur", onUp)
      this.endDrag = null
    }
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if (this.root) {
      this.root.render(
        <RenderedBlockContent
          source={this.source}
          shown={this.shown}
          delimited={this.delimited}
          view={view}
          host={dom}
          tools={this.options.blockTools !== false}
          onEditDiagram={this.options.onEditDiagram}
          onAnnotateImage={this.options.onAnnotateImage}
          onNoteLinkClick={this.options.onNoteLinkClick}
        />,
      )
      return true
    }
    return false
  }

  destroy(dom: HTMLElement) {
    this.endDrag?.()
    this.observer?.disconnect()
    this.observer = null
    const root = this.root
    this.root = null
    // Unmounting inside CodeMirror's update would unmount a React tree while
    // React is rendering. Only unmount when dom is truly disconnected.
    if (root) {
      queueMicrotask(() => {
        if (!dom.isConnected) root.unmount()
      })
    }
  }

  ignoreEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null
    if (target?.closest("button, a, input, select, textarea")) return true
    return false
  }

  /**
   * Where the caret goes when this block is clicked. Code answers to the
   * character under the pointer -- the rendering preserves the source text, so
   * the offset into it is the offset into the block's body. Everything else
   * answers by line.
   */
  private caretFor(
    view: EditorView,
    host: HTMLElement,
    event: MouseEvent,
    target: HTMLElement | null,
  ): number | null {
    const from = view.posAtDOM(host)
    const firstLine = view.state.doc.lineAt(from)
    const sourceLines = this.source.split("\n")
    const totalLines = sourceLines.length

    const code = target?.closest("pre")?.querySelector("code")
    if (code) {
      const offset = offsetInCode(code, event)
      if (offset !== null) {
        return Math.min(firstLine.to + 1 + offset, from + this.source.length)
      }
    }
    const rows = [...host.querySelectorAll("tr")]
    const row = target?.closest("tr")
    const rowIndex = row ? rows.indexOf(row as HTMLTableRowElement) : null
    const cell = target?.closest("td, th")
    if (row && cell && rowIndex !== null) {
      const line = view.state.doc.line(
        Math.min(
          firstLine.number +
            clickedSourceLine(rowIndex, totalLines, this.delimited),
          view.state.doc.lines,
        ),
      )
      const index = [...row.children].indexOf(cell)
      if (index >= 0) return line.from + caretInTableRow(line.text, index)
      return line.to
    }

    // Spatial coordinate mapping for non-table blocks:
    // Maps click position to line and column within block instead of jumping to the bottom
    const rect = host.getBoundingClientRect()
    const relY = Math.max(0, event.clientY - rect.top)
    const fraction = relY / Math.max(rect.height, 1)

    let lineOffset = Math.floor(fraction * totalLines)
    lineOffset = Math.max(0, Math.min(lineOffset, totalLines - 1))
    if (this.delimited && totalLines > 2) {
      lineOffset = Math.max(1, Math.min(lineOffset, totalLines - 2))
    }

    const targetLineNum = Math.min(firstLine.number + lineOffset, view.state.doc.lines)
    const targetLine = view.state.doc.line(targetLineNum)

    const relX = Math.max(0, event.clientX - rect.left - 16)
    const approxCol = Math.max(0, Math.round(relX / 8.5))
    const col = Math.min(approxCol, targetLine.text.length)

    return targetLine.from + col
  }
}

/** Character offset of a click within a rendered code body, or null. */
function offsetInCode(code: Element, event: MouseEvent): number | null {
  const caret = document.caretRangeFromPoint?.(event.clientX, event.clientY)
  if (!caret || !code.contains(caret.startContainer)) return null
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
  let offset = 0
  let node = walker.nextNode()
  while (node) {
    if (node === caret.startContainer) return offset + caret.startOffset
    offset += node.textContent?.length ?? 0
    node = walker.nextNode()
  }
  return null
}

function blockRange(state: EditorState, from: number, to: number): TextRange {
  return { from: state.doc.lineAt(from).from, to: state.doc.lineAt(to).to }
}

function decorate(state: EditorState, options: LiveMarkdownOptions): DecorationSet {
  const selection = options.revealOnFocusOnly && !state.field(focusedField, false) ? [] : state.selection.ranges
  const marks: Range<Decoration>[] = []
  const rendered: TextRange[] = []

  const renderBlock = (from: number, to: number, delimited = false, alwaysRender = false) => {
    const range = blockRange(state, from, to)
    if (!alwaysRender && lineIsBeingEdited(selection, range.from, range.to)) return false
    rendered.push(range)
    marks.push(
      Decoration.replace({
        block: true,
        widget: new RenderedBlock(
          state.doc.sliceString(range.from, range.to),
          delimited,
          options,
        ),
      }).range(range.from, range.to),
    )
    return true
  }

  const docText = state.doc.toString()
  const NOTE_LINK_MATCH_RE = /(?:\[\[|\[)([a-f0-9-]+)\|([^\]\n]+)(?:\]\]|\])/g
  const noteLinks: Array<{ from: number; to: number; id: string; label: string }> = []
  let linkMatch: RegExpExecArray | null
  while ((linkMatch = NOTE_LINK_MATCH_RE.exec(docText)) !== null) {
    noteLinks.push({
      from: linkMatch.index,
      to: linkMatch.index + linkMatch[0].length,
      id: linkMatch[1],
      label: linkMatch[2],
    })
  }

  const { display: displayMath, inline: inlineMath } = mathRanges(state)
  const inInlineMath = (from: number, to: number) => inlineMath.some((r) => from < r.to && to > r.from)

  for (const { from, to } of displayMath) renderBlock(from, to, true)

  syntaxTree(state).iterate({
    enter: (node) => {
      if (noteLinks.some((l) => node.from >= l.from && node.to <= l.to)) {
        return false
      }
      if (rendersAsBlock(node.name)) {
        if (!renderBlock(node.from, node.to, isDelimitedBlock(node.name))) {
          if (node.name === "Table") {
            const first = state.doc.lineAt(node.from).number
            const last = state.doc.lineAt(node.to).number
            for (let n = first; n <= last; n++) {
              const line = state.doc.line(n)
              marks.push(tableLine.range(line.from))
            }
          }
        }
        return false
      }
      if (node.name === "FencedCode" && !renderBlock(node.from, node.to, true)) {
        // Being edited: still dressed as code, so revealing the source is not
        // a change of mode.
        const first = state.doc.lineAt(node.from).number
        const last = state.doc.lineAt(node.to).number
        for (let n = first; n <= last; n++) {
          const line = state.doc.line(n)
          marks.push(codeLine.range(line.from))
          if (n === first || n === last) marks.push(fenceLine.range(line.from))
        }
        return false
      }
      if (hidesBlock(node.name)) {
        const range = blockRange(state, node.from, node.to)
        if (rendered.some((r) => range.from >= r.from && range.to <= r.to)) return false
        if (lineIsBeingEdited(selection, range.from, range.to)) return false
        rendered.push(range)
        marks.push(hiddenBlock.range(range.from, range.to))
        return false
      }
      if (node.name === "Paragraph" && isImageOnlyParagraph(state.doc.sliceString(node.from, node.to))) {
        // A diagram is the image plus the sidecar comment beneath it.
        const imageLine = state.doc.lineAt(node.to)
        const next = imageLine.number < state.doc.lines ? state.doc.line(imageLine.number + 1) : null
        const to = next && EXCALIDRAW_COMMENT.test(next.text.trim()) ? next.to : node.to
        const range = blockRange(state, node.from, to)
        const isEditingSource = selection.some(
          (r) => r.empty && r.from > range.from && r.from < range.to,
        )
        if (!isEditingSource) {
          renderBlock(node.from, to, false, true)
          return false
        }
      }
      if (node.name === "Image") {
        if (rendered.some((r) => node.from >= r.from && node.to <= r.to)) return false
        const line = state.doc.lineAt(node.from)
        const lineText = line.text.trim()
        const nodeText = state.doc.sliceString(node.from, node.to).trim()
        if (lineText === nodeText) {
          const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null
          const to = next && EXCALIDRAW_COMMENT.test(next.text.trim()) ? next.to : line.to
          const range = blockRange(state, line.from, to)
          const isEditingSource = selection.some(
            (r) => r.empty && r.from > range.from && r.from < range.to,
          )
          if (!isEditingSource) {
            renderBlock(line.from, to, false, true)
            return false
          }
        }
      }
      if (node.name === "Blockquote") {
        for (let pos = node.from; pos <= node.to; ) {
          const line = state.doc.lineAt(pos)
          marks.push(quoteLine.range(line.from))
          pos = line.to + 1
        }
        return
      }
      if (node.name === "ListItem") {
        if (rendered.some((r) => node.from >= r.from && node.to <= r.to)) return
        const line = state.doc.lineAt(node.from)
        const indentMatch = line.text.match(/^(\s*)/)
        const leadingSpaces = indentMatch ? indentMatch[1].length : 0
        const level = Math.min(Math.floor(leadingSpaces / 2), 4)

        const isTaskDone = TASK_LINE.exec(line.text)?.[4].toLowerCase() === "x"
        const lineClass = `cm-md-list-line cm-md-list-l${level}${isTaskDone ? " cm-md-task-done" : ""}`
        marks.push(Decoration.line({ class: lineClass }).range(line.from))
      }
      if (node.name === "ListMark") {
        if (rendered.some((r) => node.from >= r.from && node.to <= r.to)) return
        const line = state.doc.lineAt(node.from)
        if (!lineIsBeingEdited(selection, line.from, line.to)) {
          // 1. Task list item: `- [ ] `, `- [x] `, or numbered, `1. [ ] `
          const taskMatch = TASK_LINE.exec(line.text)
          if (taskMatch) {
            const [whole, indent, marker, gap, box] = taskMatch
            const markFrom = line.from + indent.length
            const markTo = markFrom + marker.length
            const ordered = /^\d/.test(marker)
            // A bullet's box takes the bullet's place; a numbered task keeps its number.
            if (ordered) marks.push(orderedMark.range(markFrom, markTo))
            marks.push(
              Decoration.replace({
                widget: new TaskWidget(box.toLowerCase() === "x", markFrom),
              }).range(ordered ? markTo + gap.length : markFrom, line.from + whole.length),
            )
            return
          }

          // 2. Bullet list item: `- `, `* `, `+ `
          const markText = state.doc.sliceString(node.from, node.to)
          if (markText === "-" || markText === "*" || markText === "+") {
            let end = node.to
            if (state.doc.sliceString(end, end + 1) === " ") end += 1
            const indentMatch = line.text.match(/^(\s*)/)
            const level = indentMatch ? Math.min(Math.floor(indentMatch[1].length / 2), 4) : 0
            marks.push(
              Decoration.replace({
                widget: new BulletWidget(level),
              }).range(node.from, end),
            )
            return
          }

          // 3. Ordered list item: `1.`, `2.`, etc.
          if (/^\d+[.)]$/.test(markText)) {
            marks.push(orderedMark.range(node.from, node.to))
            return
          }
        }
        return
      }
      if (!hidesMark(node.name, node.node.parent?.name)) return
      if (inInlineMath(node.from, node.to)) return
      if (node.name === "EmphasisMark") {
        const parent = node.node.parent
        if (parent) {
          const parentText = state.doc.sliceString(parent.from, parent.to)
          if (parentText.includes("LUMINARY_IMG")) return
        }
      }
      if (rendered.some((r) => node.from >= r.from && node.to <= r.to)) return
      const line = state.doc.lineAt(node.from)
      if (lineIsBeingEdited(selection, line.from, line.to)) return
      // The space after `###` or `>` belongs to the marker: left behind it
      // indents the text it was marking.
      let end = node.to
      if (
        (node.name === "HeaderMark" || node.name === "QuoteMark") &&
        state.doc.sliceString(end, end + 1) === " "
      ) {
        end += 1
      }
      if (end > node.from) marks.push(hiddenMark.range(node.from, end))
    },
  })

  for (const span of inlineMath) {
    if (rendered.some((r) => span.from >= r.from && span.to <= r.to)) continue
    const line = state.doc.lineAt(span.from)
    if (lineIsBeingEdited(selection, line.from, line.to)) continue
    const source = state.doc.sliceString(span.from, span.to)
    let fence = 0
    while (source[fence] === "$") fence++
    marks.push(
      Decoration.replace({ widget: new InlineMathWidget(source.slice(fence, -fence)) }).range(span.from, span.to),
    )
  }

  // Render note links that are not currently being edited as interactive pills
  for (const link of noteLinks) {
    if (rendered.some((r) => link.from >= r.from && link.to <= r.to)) continue
    if (inInlineMath(link.from, link.to)) continue
    const isEditing = selection.some((r) => r.from <= link.to && r.to >= link.from)
    if (!isEditing) {
      marks.push(
        Decoration.replace({
          widget: new NoteLinkWidget(link.id, link.label, options.onNoteLinkClick),
        }).range(link.from, link.to),
      )
    }
  }

  marks.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide)
  return Decoration.set(marks, true)
}

export const liveThemeSpec = {
  ".cm-md-note-link-pill": {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    padding: "1px 8px",
    margin: "0 2px",
    borderRadius: "9999px",
    fontSize: "0.85em",
    fontWeight: "500",
    lineHeight: "1.4",
    verticalAlign: "baseline",
    cursor: "pointer",
    backgroundColor: "hsl(var(--primary) / 0.1)",
    color: "hsl(var(--primary))",
    border: "1px solid hsl(var(--primary) / 0.25)",
    transition: "all 0.15s ease",
    userSelect: "none",
  },
  ".cm-md-note-link-pill:hover": {
    backgroundColor: "hsl(var(--primary) / 0.2)",
    borderColor: "hsl(var(--primary) / 0.45)",
    transform: "translateY(-0.5px)",
  },
  ".cm-md-note-link-icon": {
    flexShrink: "0",
    opacity: "0.85",
  },
  ".cm-md-note-link-text": {
    maxWidth: "320px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  ".cm-md-quote": {
    borderLeft: "2px solid hsl(var(--border))",
    paddingLeft: "10px",
    color: "hsl(var(--muted-foreground))",
  },
  // Padding, never margin: CodeMirror's height map cannot see a block widget's
  // margins, so every margin pixel shifts each click and arrow below the block.
  ".cm-md-block": {
    padding: "6px 0",
    position: "relative",
    whiteSpace: "normal",
    fontSize: "inherit",
  },
  ".cm-md-block .prose": {
    margin: "0 !important",
    maxWidth: "none !important",
    fontSize: "inherit !important",
    lineHeight: "1.65 !important",
  },
  ".cm-md-block .prose > *": {
    marginTop: "0.35rem !important",
    marginBottom: "0.35rem !important",
  },
  ".cm-md-block figure": {
    margin: "0.5rem 0 !important",
  },
  ".cm-line": {
    lineHeight: "1.65",
  },
  ".cm-md-code": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.92em",
    backgroundColor: "hsl(var(--muted) / 0.6)",
  },
  ".cm-md-fence": { color: "hsl(var(--muted-foreground))", opacity: "0.55" },
  ".cm-md-table-line": {
    fontFamily: "var(--font-mono)",
    fontSize: "0.92em",
    letterSpacing: "-0.01em",
    lineHeight: "1.5",
    backgroundColor: "hsl(var(--muted) / 0.25)",
    paddingLeft: "4px",
  },
  ".cm-md-inline-math .katex": { fontSize: "1.1em" },
  ".cm-md-block img": { maxWidth: "100%", height: "auto" },
  ".cm-md-block table": {
    width: "auto",
    minWidth: "min(100%, 360px)",
    maxWidth: "100%",
    borderCollapse: "collapse",
    margin: "6px 0",
    fontSize: "0.95em",
    lineHeight: "1.45",
  },
  ".cm-md-block th": {
    padding: "6px 12px",
    backgroundColor: "hsl(var(--muted) / 0.6)",
    color: "hsl(var(--foreground))",
    fontWeight: "600",
    fontSize: "0.85em",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    border: "1px solid hsl(var(--border))",
    textAlign: "left",
    whiteSpace: "nowrap",
  },
  ".cm-md-block td": {
    padding: "6px 12px",
    border: "1px solid hsl(var(--border))",
    color: "hsl(var(--foreground) / 0.9)",
    verticalAlign: "top",
    fontSize: "inherit",
  },
  ".cm-md-block tr:nth-child(even) td": {
    backgroundColor: "hsl(var(--muted) / 0.15)",
  },
  ".cm-md-block tr:hover td": {
    backgroundColor: "hsl(var(--accent) / 0.3)",
  },
  ".cm-md-block pre": {
    fontFamily: "var(--font-mono) !important",
    fontSize: "0.92em !important",
    lineHeight: "1.6 !important",
    padding: "0.85em 1.15em !important",
    margin: "0.5rem 0 !important",
    borderRadius: "0.5rem !important",
  },
  ".cm-md-block pre code": {
    fontFamily: "var(--font-mono) !important",
    fontSize: "inherit !important",
    lineHeight: "inherit !important",
  },
  ".cm-md-block .katex-display": {
    margin: "0.75rem 0 !important",
    padding: "0.4rem 0",
  },
  ".cm-md-block .katex-display > .katex": {
    fontSize: "1.25em !important",
  },
  ".cm-md-bullet": {
    display: "inline-block",
    width: "1.2rem",
    textAlign: "left",
    color: "hsl(var(--primary))",
    userSelect: "none",
    fontWeight: "bold",
    lineHeight: "1",
    fontSize: "1.05em",
  },
  ".cm-md-bullet-l0": {
    color: "hsl(var(--primary))",
  },
  ".cm-md-bullet-l1": {
    color: "hsl(var(--primary) / 0.85)",
  },
  ".cm-md-bullet-l2": {
    color: "hsl(var(--muted-foreground))",
  },
  ".cm-md-task-widget": {
    display: "inline-flex",
    alignItems: "center",
    marginRight: "0.45rem",
    verticalAlign: "middle",
  },
  ".cm-md-task-checkbox": {
    cursor: "pointer",
    accentColor: "hsl(var(--primary))",
    width: "0.95rem",
    height: "0.95rem",
    margin: "0",
  },
  ".cm-md-task-done": {
    textDecoration: "line-through",
    color: "hsl(var(--muted-foreground))",
    opacity: "0.7",
  },
  ".cm-md-ordered-mark": {
    fontVariantNumeric: "tabular-nums",
    fontWeight: "600",
    color: "hsl(var(--primary) / 0.9)",
  },
} satisfies Parameters<typeof EditorView.theme>[0]

const liveTheme = EditorView.theme(liveThemeSpec)

// A state field, not a view plugin: CodeMirror refuses block decorations from
// a plugin, and a rendered table is a block.
/**
 * A replaced block is one position to CodeMirror, so vertical motion jumps the
 * whole thing -- a table could only be entered with the mouse. Down and up put
 * the caret on the block's first or last line of content instead, which is what
 * reveals it.
 */
function isAtVisualEdge(view: EditorView, head: number, dir: 1 | -1): { atEdge: boolean; visualPos?: number } {
  try {
    if (typeof view.coordsAtPos !== "function" || typeof view.posAtCoords !== "function") {
      return { atEdge: true }
    }
    const coords = view.coordsAtPos(head)
    if (!coords) return { atEdge: true }
    const line = view.state.doc.lineAt(head)
    if (dir === -1) {
      const posAbove = view.posAtCoords({ x: coords.left, y: coords.top - 5 })
      if (posAbove !== null && view.state.doc.lineAt(posAbove).number === line.number && posAbove !== head) {
        return { atEdge: false, visualPos: posAbove }
      }
      return { atEdge: true }
    } else {
      const posBelow = view.posAtCoords({ x: coords.left, y: coords.bottom + 5 })
      if (posBelow !== null && view.state.doc.lineAt(posBelow).number === line.number && posBelow !== head) {
        return { atEdge: false, visualPos: posBelow }
      }
      return { atEdge: true }
    }
  } catch {
    return { atEdge: true }
  }
}

export function stepInto(view: EditorView, field: StateField<DecorationSet>, dir: 1 | -1): boolean {
  const sel = view.state.selection.main
  const { doc } = view.state

  // If there is an active selection (e.g. selected image or text range):
  // collapse to the leading edge in the direction of motion
  let head = sel.head
  if (!sel.empty) {
    head = dir === -1 ? sel.from : sel.to
  }

  const line = doc.lineAt(head)
  const column = head - line.from

  // 1. If moving within wrapped visual lines of the same paragraph, move visually
  const visual = isAtVisualEdge(view, head, dir)
  if (!visual.atEdge && visual.visualPos !== undefined) {
    view.dispatch({ selection: { anchor: visual.visualPos }, scrollIntoView: true })
    return true
  }

  // 2. We are crossing to an adjacent line
  const targetNum = line.number + dir
  if (targetNum < 1) {
    view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true })
    return true
  }
  if (targetNum > doc.lines) {
    view.dispatch({ selection: { anchor: doc.length }, scrollIntoView: true })
    return true
  }

  const targetLine = doc.line(targetNum)
  let anchor: number | null = null

  // Check if target line is inside or covered by a RenderedBlock decoration
  try {
    view.state.field(field).between(targetLine.from, targetLine.to, (from, to, deco) => {
      if (anchor !== null) return
      const widget = deco.spec?.widget
      if (!widget || typeof widget !== "object" || !("source" in widget)) return

      const widgetSource = (widget as { source: string }).source
      const widgetDelimited = Boolean((widget as { delimited?: boolean }).delimited)

      if (isImageBlock(widgetSource)) {
        const blockLineFrom = doc.lineAt(from).number
        const blockLineTo = doc.lineAt(to).number
        const nextNum = dir === 1 ? blockLineTo + 1 : blockLineFrom - 1
        if (nextNum >= 1 && nextNum <= doc.lines) {
          anchor = dir === 1 ? doc.line(nextNum).from : doc.line(nextNum).to
        } else {
          anchor = dir === 1 ? doc.line(blockLineTo).to : doc.line(blockLineFrom).from
        }
        return
      }

      const lines = widgetSource.split("\n").length
      const offset =
        dir === 1
          ? firstEditableLine(widgetDelimited)
          : clickedSourceLine(null, lines, widgetDelimited)
      const blockStartLine = doc.lineAt(from).number
      const destLine = doc.line(Math.min(blockStartLine + offset, doc.lines))
      if (destLine.text.includes("|")) {
        const cellPos = caretInTableRow(destLine.text, 0)
        anchor = destLine.from + cellPos
      } else {
        anchor = destLine.from + columnOffset(destLine.text, column)
      }
    })
  } catch {
    // If field lookup fails, fallback to line-based navigation
  }

  if (anchor !== null) {
    view.dispatch({ selection: { anchor }, scrollIntoView: true })
    return true
  }

  // 3. Target line is a normal line or blank line: land on it cleanly without coordinate jumping!
  const col = columnOffset(targetLine.text, column)
  view.dispatch({ selection: { anchor: targetLine.from + col }, scrollIntoView: true })
  return true
}

function stepHorizontal(view: EditorView, field: StateField<DecorationSet>, dir: 1 | -1): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const { doc } = view.state
  const head = sel.head

  try {
    let handled = false
    const decorations = view.state.field(field)

    if (dir === 1) {
      // Forward arrow (ArrowRight)
      decorations.between(head, Math.min(head + 2, doc.length), (from, _to, deco) => {
        if (handled) return
        const widget = deco.spec?.widget
        if (!widget || typeof widget !== "object" || !("source" in widget)) return

        const widgetDelimited = Boolean((widget as { delimited?: boolean }).delimited)
        const blockStartLine = doc.lineAt(from)
        if (head === blockStartLine.from || head === from || head === Math.max(0, from - 1)) {
          const offset = firstEditableLine(widgetDelimited)
          const targetLine = doc.line(Math.min(blockStartLine.number + offset, doc.lines))
          view.dispatch({ selection: { anchor: targetLine.from }, scrollIntoView: true })
          handled = true
        }
      })
    } else {
      // Backward arrow (ArrowLeft)
      decorations.between(Math.max(0, head - 2), head, (from, to, deco) => {
        if (handled) return
        const widget = deco.spec?.widget
        if (!widget || typeof widget !== "object" || !("source" in widget)) return

        const widgetSource = (widget as { source: string }).source
        const widgetDelimited = Boolean((widget as { delimited?: boolean }).delimited)
        const lines = widgetSource.split("\n").length
        const blockStartLine = doc.lineAt(from)

        if (head === to || head === Math.min(doc.length, to + 1)) {
          const offset = clickedSourceLine(null, lines, widgetDelimited)
          const targetLine = doc.line(Math.min(blockStartLine.number + offset, doc.lines))
          view.dispatch({ selection: { anchor: targetLine.to }, scrollIntoView: true })
          handled = true
        }
      })
    }

    if (handled) return true
  } catch {
    // fallback
  }

  return false
}

export function liveField(options: LiveMarkdownOptions) {
  return StateField.define<DecorationSet>({
    create: (state) => decorate(state, options),
    update(value, tr) {
      const redraw = tr.effects.some((effect) => effect.is(setFocused) || effect.is(redrawImages))
      // A long note is parsed a stretch at a time, after it opens: a block past the first
      // stretch is drawn when the parser reaches it, or it would stay source until the next
      // edit or tap (a 14 KB note showed every image below its first 3 KB as markdown).
      const parsed = syntaxTree(tr.state) !== syntaxTree(tr.startState)
      if (!tr.docChanged && !redraw && !parsed && tr.state.selection.eq(tr.startState.selection)) return value
      return decorate(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}

export function liveMarkdown(options: LiveMarkdownOptions = {}): Extension {
  const field = liveField(options)
  return [
    // Before the field, which reads it.
    options.revealOnFocusOnly
      ? [focusedField, EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing))]
      : [],
    field,
    Prec.high(
      keymap.of([
        { key: "ArrowDown", run: (view) => stepInto(view, field, 1) },
        { key: "ArrowUp", run: (view) => stepInto(view, field, -1) },
        { key: "ArrowRight", run: (view) => stepHorizontal(view, field, 1) },
        { key: "ArrowLeft", run: (view) => stepHorizontal(view, field, -1) },
      ]),
    ),
    // Inline, so it beats the base theme's monospace rule whatever order the
    // two style modules are mounted in. Prose is what is being written here.
    EditorView.contentAttributes.of({ style: "font-family: var(--font-sans)" }),
    liveTheme,
  ]
}
