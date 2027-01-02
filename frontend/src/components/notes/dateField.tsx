/** Dates in a note open a calendar when clicked; what is picked replaces the date's own text. */

import { syntaxTree } from "@codemirror/language"
import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state"
import {
  Decoration,
  EditorView,
  ViewPlugin,
  showTooltip,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view"
import { useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"

import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Input } from "@/components/ui/input"
import { clock, formatNoteDate, noteDatesIn, onDay, type NoteDate } from "@/lib/noteDates"

const LITERAL = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "HTMLTag", "URL"])

function inLiteral(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent)
    if (LITERAL.has(n.name)) return true
  return false
}

/** The date whose text covers *pos*, edges included, outside code. */
export function noteDateAt(state: EditorState, pos: number): NoteDate | null {
  const line = state.doc.lineAt(pos)
  const hit = noteDatesIn(line.text).find((d) => line.from + d.from <= pos && pos <= line.from + d.to)
  if (!hit || inLiteral(state, line.from + hit.from)) return null
  return { ...hit, from: line.from + hit.from, to: line.from + hit.to }
}

const openDate = StateEffect.define<number | null>()

/** Start of the date whose calendar is open. */
export const openDateField = StateField.define<number | null>({
  create: () => null,
  update(open, tr) {
    for (const effect of tr.effects) if (effect.is(openDate)) return effect.value
    if (open === null) return null
    if (!tr.docChanged) return open
    const at = tr.changes.mapPos(open, -1)
    return noteDateAt(tr.state, at)?.from === at ? at : null
  },
})

/** Writes *date* over the one at *from*. */
export function setNoteDate(view: EditorView, from: number, date: Date, withTime: boolean, close: boolean): void {
  const old = noteDateAt(view.state, from)
  if (!old) return
  const insert = formatNoteDate(date, withTime)
  if (!close && view.state.sliceDoc(old.from, old.to) === insert) return
  view.dispatch({
    changes: { from: old.from, to: old.to, insert },
    selection: { anchor: old.from + insert.length },
    effects: close ? openDate.of(null) : [],
    userEvent: "input.date",
  })
}

/** Opens the calendar of the date at the caret, or writes today's where there is none. */
export function dateAtCaret(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  const date = noteDateAt(view.state, from)
  if (date) view.dispatch({ effects: openDate.of(date.from) })
  else {
    const insert = formatNoteDate(new Date())
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.date" })
  }
  return true
}

function DatePicker({ view, touch }: { view: EditorView; touch: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const from = view.state.field(openDateField)
  const shown = from === null ? null : noteDateAt(view.state, from)

  useEffect(() => {
    const close = () => view.dispatch({ effects: openDate.of(null) })
    // Window capture: a dialog around the editor takes Escape at the document.
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      close()
      if (!touch) view.focus()
    }
    function onPress(e: PointerEvent) {
      if (!host.current?.contains(e.target as Node)) close()
    }
    window.addEventListener("keydown", onKey, { capture: true })
    window.addEventListener("pointerdown", onPress, { capture: true })
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true })
      window.removeEventListener("pointerdown", onPress, { capture: true })
    }
  }, [view, touch])

  if (!shown) return null
  const { date, hasTime } = shown
  const pick = (day: Date) => {
    setNoteDate(view, shown.from, onDay(date, day), hasTime, true)
    if (!touch) view.focus()
  }
  return (
    <div ref={host} role="dialog" aria-label="Choose a date" className="p-2">
      <Calendar selected={date} onSelect={pick} touch={touch} />
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-hairline pt-2">
        <Button variant="ghost" onClick={() => pick(new Date())}>
          Today
        </Button>
        <Input
          type="time"
          aria-label="Time"
          title="Time; clear it to keep only the date"
          className="h-8 w-auto"
          defaultValue={hasTime ? clock(date) : ""}
          onChange={(e) => {
            const [hours, minutes] = e.target.value.split(":").map(Number)
            const at = new Date(date)
            if (e.target.value) at.setHours(hours, minutes)
            setNoteDate(view, shown.from, at, e.target.value !== "", false)
          }}
        />
      </div>
    </div>
  )
}

const dateMark = Decoration.mark({ class: "cm-note-date", attributes: { title: "Change the date" } })

function drawDates(view: EditorView): DecorationSet {
  const marks: Range<Decoration>[] = []
  for (const { from, to } of view.visibleRanges) {
    const start = view.state.doc.lineAt(from).from
    for (const date of noteDatesIn(view.state.sliceDoc(start, view.state.doc.lineAt(to).to)))
      if (!inLiteral(view.state, start + date.from)) marks.push(dateMark.range(start + date.from, start + date.to))
  }
  return Decoration.set(marks, true)
}

const dateMarks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = drawDates(view)
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState))
        this.decorations = drawDates(u.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const dateTheme = EditorView.theme({
  ".cm-note-date": {
    cursor: "pointer",
    whiteSpace: "nowrap",
    borderRadius: "4px",
    backgroundColor: "hsl(var(--lum-sunken))",
    boxShadow: "0 0 0 1px hsl(var(--lum-hairline))",
  },
  ".cm-note-date:hover": { boxShadow: "0 0 0 1px hsl(var(--lum-line-strong))" },
  ".cm-tooltip.cm-date-picker": {
    fontFamily: "var(--font-sans)",
    backgroundColor: "hsl(var(--lum-raised))",
    color: "hsl(var(--lum-ink-1))",
    border: "1px solid hsl(var(--lum-hairline))",
    borderRadius: "8px",
    zIndex: "60",
  },
})

/** *touch*: cells for a thumb, and a picked date does not bring the keyboard back. */
export function noteDateField({ touch = false }: { touch?: boolean } = {}): Extension {
  return [
    openDateField,
    dateMarks,
    showTooltip.compute([openDateField], (state) => {
      const pos = state.field(openDateField)
      if (pos === null) return null
      return {
        pos,
        create(view) {
          const dom = document.createElement("div")
          dom.className = "cm-date-picker"
          const root = createRoot(dom)
          root.render(<DatePicker view={view} touch={touch} />)
          return {
            dom,
            update: () => root.render(<DatePicker view={view} touch={touch} />),
            // After this frame: a root may not unmount while React is rendering another.
            destroy: () => queueMicrotask(() => root.unmount()),
          }
        },
      }
    }),
    EditorView.domEventHandlers({
      // Unfocused, the press would only raise a phone's keyboard under the calendar.
      mousedown: (event, view) => {
        if (view.hasFocus || !(event.target as HTMLElement).closest?.(".cm-note-date")) return false
        event.preventDefault()
        return true
      },
      click: (event, view) => {
        const target = (event.target as HTMLElement).closest?.(".cm-note-date")
        if (!target || !view.state.selection.main.empty) return false
        const date = noteDateAt(view.state, view.posAtDOM(target))
        if (!date) return false
        view.dispatch({ effects: openDate.of(date.from) })
        return true
      },
    }),
    dateTheme,
  ]
}
