import { history } from "@codemirror/commands"
import { markdown, markdownLanguage } from "@codemirror/lang-markdown"
import { EditorState, type Extension } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { describe, expect, it } from "vitest"

import { liveMarkdown, redrawImages, setFocused } from "@/components/notes/liveMarkdown"

import { continueList, liveNoteExtensions, redoEdit, renderedLinkAt, runEdit, undoEdit } from "./liveNote"
import { toggleInline } from "./markdownEdit"

interface Deco {
  spec?: { widget?: { checked?: boolean; options?: { blockTools?: boolean } } }
}
interface DecoSet {
  size: number
  between: (from: number, to: number, f: (from: number, to: number, deco: Deco) => void) => void
}

/** The live preview's decorations, for what the page would draw. Its field holds the first set. */
function decorations(state: EditorState): Deco[] {
  // @ts-expect-error private field access for test assertion
  const set = (state.values as unknown[]).find(
    (v): v is DecoSet => Boolean(v && typeof v === "object" && "between" in v && "size" in v),
  )
  const out: Deco[] = []
  set?.between(0, state.doc.length, (_f, _t, d) => void out.push(d))
  return out
}

/** Task boxes drawn: a line whose markers are revealed shows `- [ ]` as text instead. */
function taskBoxes(state: EditorState): number {
  return decorations(state).filter((d) => typeof d.spec?.widget?.checked === "boolean").length
}

function phoneState(doc: string, anchor = 0, extra: Extension[] = []): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor },
    extensions: [
      history(),
      markdown({ base: markdownLanguage }),
      liveMarkdown({ revealOnFocusOnly: true, blockTools: false }),
      ...extra,
    ],
  })
}

/** Enough of a view for commands: its state, and a dispatch that moves it on. */
function mockView(state: EditorState) {
  const view = {
    state,
    focused: false,
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      view.state = view.state.update(spec).state
    },
    focus() {
      view.focused = true
    },
  }
  return view as typeof view & EditorView
}

const TASKS = "- [ ] one\n- [ ] two"

describe("the phone's live note", () => {
  it("draws every line rendered while the keyboard is down, the caret's line too", () => {
    expect(taskBoxes(phoneState(TASKS, 3))).toBe(2)
  })

  it("shows the caret line's markers once the editor has the focus, and hides them again", () => {
    let state = phoneState(TASKS, 3)
    state = state.update({ effects: setFocused.of(true) }).state
    expect(taskBoxes(state)).toBe(1)
    state = state.update({ effects: setFocused.of(false) }).state
    expect(taskBoxes(state)).toBe(2)
  })

  it("leaves the desktop's editor revealing the caret line without the focus", () => {
    const state = EditorState.create({
      doc: TASKS,
      selection: { anchor: 3 },
      extensions: [markdown({ base: markdownLanguage }), liveMarkdown()],
    })
    expect(taskBoxes(state)).toBe(1)
  })

  it("draws a code block without the hover tools, which a phone cannot reach", () => {
    const blocks = decorations(phoneState("text\n\n```js\nlet a = 1\n```\n")).filter((d) => d.spec?.widget?.options)
    expect(blocks.length).toBe(1)
    expect(blocks[0].spec?.widget?.options?.blockTools).toBe(false)
  })
})

describe("continueList", () => {
  it("carries a list on at Enter and ends it on an empty item", () => {
    const view = mockView(phoneState("- one", 5))
    expect(continueList(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("- one\n- ")
    expect(continueList(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("- one\n")
  })

  it("leaves Enter outside a list to the editor", () => {
    expect(continueList(mockView(phoneState("plain", 5)))).toBe(false)
  })
})

describe("runEdit", () => {
  it("formats the selection as one step to undo, and keeps the keyboard up", () => {
    const view = mockView(
      EditorState.create({
        doc: "make this bold",
        selection: { anchor: 10, head: 14 },
        extensions: [history()],
      }),
    )
    runEdit(view, (t, s, e) => toggleInline(t, s, e, "bold"))
    expect(view.state.doc.toString()).toBe("make this **bold**")
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("bold")
    expect(view.focused).toBe(true)
    expect(undoEdit(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("make this bold")
    expect(redoEdit(view)).toBe(true)
    expect(view.state.doc.toString()).toBe("make this **bold**")
  })
})

describe("renderedLinkAt", () => {
  const doc = "first line\nsee [the site](https://example.com) here"
  const inLink = doc.indexOf("the site") + 2

  it("is the address of a link drawn as a link", () => {
    expect(renderedLinkAt(phoneState(doc, 0), inLink, true)).toBe("https://example.com")
    // With the keyboard down, the caret's line is drawn too.
    expect(renderedLinkAt(phoneState(doc, inLink), inLink, false)).toBe("https://example.com")
  })

  it("is null on a line being written, so a tap places the caret", () => {
    expect(renderedLinkAt(phoneState(doc, inLink), inLink, true)).toBeNull()
  })

  it("is null off a link", () => {
    expect(renderedLinkAt(phoneState(doc, 0), 2, false)).toBeNull()
  })
})

describe("checklists in the live preview", () => {
  /** What draws over each range: the widget's or the mark's name, with the text it covers. */
  function drawn(doc: string): string[] {
    const state = EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [markdown({ base: markdownLanguage }), liveMarkdown()],
    })
    const out: string[] = []
    // @ts-expect-error private field access for test assertion
    const set = (state.values as unknown[]).find((v) => v && typeof v === "object" && "between" in v && "size" in v) as {
      between: (from: number, to: number, f: (from: number, to: number, d: { spec: { widget?: object; class?: string } }) => void) => void
    }
    set.between(0, state.doc.length, (f, t, d) => {
      if (f === t) return
      const what = d.spec.widget ? d.spec.widget.constructor.name : d.spec.class
      out.push(`${what} ${JSON.stringify(state.sliceDoc(f, t))}`)
    })
    return out
  }

  it("draws a box for a numbered task and keeps its number", () => {
    expect(drawn("x\n\n1. [ ] two")).toEqual(['cm-md-ordered-mark "1."', 'TaskWidget "[ ] "'])
  })

  it("draws a box over a bullet task's whole marker, however many spaces it has", () => {
    expect(drawn("x\n\n-  [x]  done")).toEqual(['TaskWidget "-  [x]  "'])
  })
})

describe("a note's images in the live preview", () => {
  const NOTE = "Text\n\n![shot|medium](__LUMINARY_IMG__/notes/a.png)\n\nMore"

  /**
   * The rendered blocks: the text they cover and the text they draw. The phone's math source
   * has a set of its own, so each set is read, and a widget held twice (the field and the
   * facet's copy of it) counts once.
   */
  function blocks(state: EditorState): { source: string; shown: string }[] {
    const seen = new Set<object>()
    const out: { source: string; shown: string }[] = []
    // @ts-expect-error private field access for test assertion
    for (const value of state.values as unknown[]) {
      if (!value || typeof value !== "object" || !("between" in value && "size" in value)) continue
      ;(value as DecoSet).between(0, state.doc.length, (_f, _t, d) => {
        const w = d.spec?.widget as { source?: string; shown?: string } | undefined
        if (!w || typeof w.shown !== "string" || seen.has(w)) return
        seen.add(w)
        out.push({ source: w.source!, shown: w.shown })
      })
    }
    return out
  }

  function noteState(urls: { current: ReadonlyMap<string, string> }): EditorState {
    return EditorState.create({
      doc: NOTE,
      selection: { anchor: 0 },
      extensions: liveNoteExtensions({
        placeholder: "",
        onChange: () => {},
        onFocusChange: () => {},
        onOpenLink: () => {},
        imageUrls: () => urls.current,
      }),
    })
  }

  it("draws the phone's copy, never the server's address, and leaves the note's text alone", () => {
    const urls = { current: new Map([["/images/local/notes/a.png", "blob:a"]]) }
    const state = noteState(urls)
    expect(blocks(state)).toEqual([
      { source: "![shot|medium](__LUMINARY_IMG__/notes/a.png)", shown: "![shot|medium](blob:a)" },
    ])
    expect(state.doc.toString()).toBe(NOTE)
  })

  it("draws nothing for an image not saved yet, and the copy once a redraw is sent", () => {
    const urls: { current: ReadonlyMap<string, string> } = { current: new Map() }
    let state = noteState(urls)
    expect(blocks(state)[0].shown).toBe("![shot|medium](about:blank)")

    urls.current = new Map([["/images/local/notes/a.png", "blob:a"]])
    state = state.update({}).state
    // Without the effect nothing is drawn again: a sync that changed nothing costs nothing.
    expect(blocks(state)[0].shown).toBe("![shot|medium](about:blank)")
    state = state.update({ effects: redrawImages.of(null) }).state
    expect(blocks(state)[0].shown).toBe("![shot|medium](blob:a)")
  })

  it("draws a block as it is written where nothing swaps its images, as on the desktop", () => {
    const state = EditorState.create({
      doc: NOTE,
      extensions: [markdown({ base: markdownLanguage }), liveMarkdown()],
    })
    expect(blocks(state)[0].shown).toBe(blocks(state)[0].source)
  })
})

