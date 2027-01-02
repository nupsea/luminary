import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { EditorState, type TransactionSpec } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { describe, expect, it } from "vitest"

import { dateAtCaret, noteDateAt, openDateField, setNoteDate } from "./dateField"

// The commands use only state and dispatch, so a state-backed stub stands in for the view.
function editor(doc: string, anchor = 0) {
  let state = EditorState.create({
    doc,
    selection: { anchor },
    extensions: [markdown({ base: markdownLanguage }), openDateField],
  })
  return {
    get state() {
      return state
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
  } as unknown as EditorView
}

const open = (view: EditorView) => view.state.field(openDateField)

describe("a date in a note", () => {
  it("is found anywhere in its text, and not in code or an address", () => {
    const { state } = editor("Met Ana Sat, 2 Jan 2027 at noon")
    expect(noteDateAt(state, 8)?.from).toBe(8)
    expect(noteDateAt(state, 23)?.from).toBe(8)
    expect(noteDateAt(state, 25)).toBeNull()
    expect(noteDateAt(editor("`Sat, 2 Jan 2027`").state, 4)).toBeNull()
    expect(noteDateAt(editor("```\nSat, 2 Jan 2027\n```").state, 8)).toBeNull()
  })

  it("opens from the keyboard, and is replaced in place when a day is picked", () => {
    const view = editor("- Sat, 2 Jan 2027, 21:55 call\n- next", 6)
    dateAtCaret(view)
    expect(open(view)).toBe(2)
    setNoteDate(view, 2, new Date(2027, 1, 14, 21, 55), true, true)
    expect(view.state.doc.toString()).toBe("- Sun, 14 Feb 2027, 21:55 call\n- next")
    expect(open(view)).toBeNull()
  })

  it("keeps the calendar open while the time is set, and lets the time be cleared", () => {
    const view = editor("Sat, 2 Jan 2027")
    dateAtCaret(view)
    setNoteDate(view, 0, new Date(2027, 0, 2, 8, 30), true, false)
    expect([view.state.doc.toString(), open(view)]).toEqual(["Sat, 2 Jan 2027, 08:30", 0])
    setNoteDate(view, 0, new Date(2027, 0, 2, 8, 30), false, false)
    expect([view.state.doc.toString(), open(view)]).toEqual(["Sat, 2 Jan 2027", 0])
  })

  it("follows its date when text is added before it, and closes when the date goes", () => {
    const view = editor("x Sat, 2 Jan 2027", 4)
    dateAtCaret(view)
    view.dispatch({ changes: { from: 0, insert: "ab " } })
    expect(open(view)).toBe(5)
    view.dispatch({ changes: { from: 5, to: 8 } })
    expect(open(view)).toBeNull()
  })

  it("writes today's date where the caret is on none", () => {
    const view = editor("Journal ", 8)
    dateAtCaret(view)
    expect(noteDateAt(view.state, 8)).not.toBeNull()
    expect(open(view)).toBeNull()
  })
})
