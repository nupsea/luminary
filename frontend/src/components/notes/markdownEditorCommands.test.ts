import { describe, expect, it } from "vitest"
import { EditorState, type StateCommand, type TransactionSpec } from "@codemirror/state"
import {
  deleteMarkupBackward,
  insertNewlineContinueMarkup,
  markdown,
  markdownLanguage,
} from "@codemirror/lang-markdown"
import {
  dedentMarkdownSpec,
  findEnclosingBlock,
  indentMarkdownSpec,
  insertBlockBreakSpec,
  insertBlockSpec,
  insertDictationSpec,
  insertInlineSpec,
  moveBlockOrLineSpec,
  pasteMarkdownSpec,
  replaceSelectionSpec,
  smartBackspaceSpec,
  smartDeleteSpec,
  smartEnterSpec,
  tableNextCellSpec,
  tablePrevCellSpec,
  toggleCheckboxSpec,
  toggleInlineMarkSpec,
  toggleLinkSpec,
} from "./markdownEditorCommands"

function mdState(doc: string, cursor = doc.length): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [markdown({ base: markdownLanguage })],
  })
}

function apply(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state
}

function press(state: EditorState, cmd: StateCommand): EditorState {
  let next = state
  const handled = cmd({ state, dispatch: (tr) => (next = tr.state) })
  expect(handled).toBe(true)
  return next
}

describe("insertBlockSpec", () => {
  it("pads with blank lines mid-text", () => {
    const state = mdState("before", 6)
    const next = apply(state, insertBlockSpec(state, "```mermaid\nx\n```"))
    expect(next.doc.toString()).toBe("before\n\n```mermaid\nx\n```\n\n")
  })

  it("adds no leading padding at doc start", () => {
    const state = mdState("", 0)
    const next = apply(state, insertBlockSpec(state, "block"))
    expect(next.doc.toString()).toBe("block\n\n")
  })

  it("skips trailing padding when a newline follows", () => {
    const state = mdState("a\n\nb", 1)
    const next = apply(state, insertBlockSpec(state, "block"))
    expect(next.doc.toString()).toBe("a\n\nblock\n\nb")
  })

  it("ensures a blank line before block when cursor follows a single newline", () => {
    const state = mdState("$$\nx = y + z\n$$\n", 15)
    const next = apply(state, insertBlockSpec(state, "![img](a.png)"))
    expect(next.doc.toString()).toBe("$$\nx = y + z\n$$\n\n![img](a.png)\n\n")
  })
})

describe("toggleInlineMarkSpec", () => {
  it("wraps a selection in markers", () => {
    const state = EditorState.create({ doc: "some word here", selection: { anchor: 5, head: 9 } })
    const next = apply(state, toggleInlineMarkSpec(state, "**"))
    expect(next.doc.toString()).toBe("some **word** here")
  })

  it("unwraps when the selection includes the markers", () => {
    const state = EditorState.create({ doc: "some **word** here", selection: { anchor: 5, head: 13 } })
    const next = apply(state, toggleInlineMarkSpec(state, "**"))
    expect(next.doc.toString()).toBe("some word here")
  })

  it("unwraps when markers sit just outside the selection", () => {
    const state = EditorState.create({ doc: "some **word** here", selection: { anchor: 7, head: 11 } })
    const next = apply(state, toggleInlineMarkSpec(state, "**"))
    expect(next.doc.toString()).toBe("some word here")
  })

  it("empty selection inserts a pair with the cursor inside", () => {
    const state = mdState("go ", 3)
    const next = apply(state, toggleInlineMarkSpec(state, "*"))
    expect(next.doc.toString()).toBe("go **")
    expect(next.selection.main.anchor).toBe(4)
  })
})

describe("replaceSelectionSpec", () => {
  it("rewrites an image size pipe on the selection", () => {
    const doc = "see ![Chart|small](img.png) end"
    const state = EditorState.create({ doc, selection: { anchor: 4, head: 27 } })
    const next = apply(
      state,
      replaceSelectionSpec(state, (sel) =>
        sel.replace(/!\[([^\]|]*)(?:\|[^\]]*)?\]/, "![$1|large]"),
      ),
    )
    expect(next.doc.toString()).toBe("see ![Chart|large](img.png) end")
  })
})

describe("insertInlineSpec", () => {
  it("inserts at the cursor without padding", () => {
    const state = mdState("ab", 1)
    const next = apply(state, insertInlineSpec(state, "X"))
    expect(next.doc.toString()).toBe("aXb")
  })
})

describe("insertDictationSpec", () => {
  function dictate(doc: string, cursor: number, text: string): string {
    const state = mdState(doc, cursor)
    const spec = insertDictationSpec(state, text)
    return spec ? apply(state, spec).doc.toString() : doc
  }

  it("lands at the caret, not the end of the note", () => {
    const doc = "First paragraph.\n\nSecond paragraph."
    expect(dictate(doc, "First paragraph.".length, "Added here.")).toBe(
      "First paragraph. Added here.\n\nSecond paragraph.",
    )
  })

  it("stays inside a list item instead of breaking the list", () => {
    const doc = "- one\n- \n- three"
    expect(dictate(doc, "- one\n- ".length, "Two\nlines spoken.")).toBe(
      "- one\n- Two lines spoken.\n- three",
    )
  })

  it("keeps a table row on one line and escapes pipes", () => {
    const doc = "| a | b |\n|---|---|\n| x |  |"
    const cell = doc.length - 2
    expect(dictate(doc, cell, "either | or")).toBe("| a | b |\n|---|---|\n| x | either \\| or |")
  })

  it("puts text on the separator row after the table", () => {
    const doc = "| a |\n|---|\n| x |\n\nAfter."
    expect(dictate(doc, "| a |\n|-".length, "Spoken.")).toBe(
      "| a |\n|---|\n| x |\n\nSpoken.\n\nAfter.",
    )
  })

  it("drops the full stop when the sentence carries on, and spaces both sides", () => {
    expect(dictate("The system handles data.", 11, "Quickly.")).toBe(
      "The system Quickly handles data.",
    )
  })

  it("keeps punctuation and pipes verbatim inside code", () => {
    const doc = "```\ncode\n```"
    expect(dictate(doc, "```\ncode".length, "a | b.")).toBe("```\ncode a | b.\n```")
  })

  it("replaces a selection", () => {
    expect(insertDictationSpec(mdState("x", 0), "  ")).toBeNull()
    const state = EditorState.create({ doc: "keep old keep", selection: { anchor: 5, head: 8 } })
    expect(apply(state, insertDictationSpec(state, "New.")!).doc.toString()).toBe("keep New keep")
  })
})

describe("markdown continuation (headless CM commands)", () => {
  it("continues a bullet list on Enter", () => {
    const next = press(mdState("- item"), insertNewlineContinueMarkup)
    expect(next.doc.toString()).toBe("- item\n- ")
  })

  it("continues a numbered list with the next index", () => {
    const next = press(mdState("1. alpha"), insertNewlineContinueMarkup)
    expect(next.doc.toString()).toBe("1. alpha\n2. ")
  })

  it("continues a task list with an unchecked box", () => {
    const next = press(mdState("- [x] done"), insertNewlineContinueMarkup)
    expect(next.doc.toString()).toBe("- [x] done\n- [ ] ")
  })

  it("continues a blockquote", () => {
    const next = press(mdState("> quoted"), insertNewlineContinueMarkup)
    expect(next.doc.toString()).toBe("> quoted\n> ")
  })

  it("backspace strips the empty list marker (keeps indent, per CM semantics)", () => {
    const next = press(mdState("- item\n- "), deleteMarkupBackward)
    expect(next.doc.toString()).toBe("- item\n  ")
  })
})

describe("findEnclosingBlock", () => {
  it("detects a math block", () => {
    const doc = "before\n$$\nx = 1\n$$\nafter"
    const state = mdState(doc, 12) // inside x = 1
    const block = findEnclosingBlock(state, 12)
    expect(block).not.toBeNull()
    expect(block?.type).toBe("math")
    expect(state.sliceDoc(block!.from, block!.to)).toBe("$$\nx = 1\n$$")
  })

  it("detects a markdown table", () => {
    const doc = "| A | B |\n|---|---|\n| 1 | 2 |"
    const state = mdState(doc, 22) // inside row 2
    const block = findEnclosingBlock(state, 22)
    expect(block).not.toBeNull()
    expect(block?.type).toBe("table")
    expect(state.sliceDoc(block!.from, block!.to)).toBe(doc)
  })
})

describe("moveBlockOrLineSpec (swapping blocks like LaTeX above/below Table)", () => {
  it("moves a LaTeX block down past a Table", () => {
    const doc = "$$\n\\int x dx\n$$\n\n| Col A | Col B |\n|---|---|\n| 1 | 2 |"
    const state = mdState(doc, 5) // inside LaTeX block
    const spec = moveBlockOrLineSpec(state, 1)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe(
      "| Col A | Col B |\n|---|---|\n| 1 | 2 |\n\n$$\n\\int x dx\n$$",
    )
  })

  it("moves a LaTeX block up past a Table", () => {
    const doc = "| Col A | Col B |\n|---|---|\n| 1 | 2 |\n\n$$\n\\int x dx\n$$"
    const state = mdState(doc, 48) // inside LaTeX block
    const spec = moveBlockOrLineSpec(state, -1)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe(
      "$$\n\\int x dx\n$$\n\n| Col A | Col B |\n|---|---|\n| 1 | 2 |",
    )
  })

  it("moves a single normal line up and down", () => {
    const doc = "line 1\nline 2\nline 3"
    const state = mdState(doc, 9) // inside line 2
    const downSpec = moveBlockOrLineSpec(state, 1)
    expect(downSpec).not.toBeNull()
    const downState = apply(state, downSpec!)
    expect(downState.doc.toString()).toBe("line 1\nline 3\nline 2")

    const upSpec = moveBlockOrLineSpec(state, -1)
    expect(upSpec).not.toBeNull()
    const upState = apply(state, upSpec!)
    expect(upState.doc.toString()).toBe("line 2\nline 1\nline 3")
  })
})

describe("tableNextCellSpec (Tab in tables)", () => {
  it("moves to the next cell in the same row", () => {
    const doc = "| Col A | Col B |"
    const state = mdState(doc, 3) // inside Col A
    const spec = tableNextCellSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.selection.main.anchor).toBe(10) // inside Col B
  })

  it("moves to the next row skipping the separator row", () => {
    const doc = "| Col A | Col B |\n|---|---|\n| 1 | 2 |"
    const state = mdState(doc, 11) // inside Col B on header row
    const spec = tableNextCellSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    // Should land inside the data row | 1 | 2 | on cell '1'
    expect(next.doc.lineAt(next.selection.main.anchor).text).toBe("| 1 | 2 |")
  })

  it("appends a new row when pressing Tab on the last cell of the table", () => {
    const doc = "| A | B |\n|---|---|\n| 1 | 2 |"
    const state = mdState(doc, doc.length - 2) // inside cell '2'
    const spec = tableNextCellSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("| A | B |\n|---|---|\n| 1 | 2 |\n|   |   |")
  })
})

describe("tablePrevCellSpec (Shift-Tab in tables)", () => {
  it("moves to the previous cell in the same row", () => {
    const doc = "| Col A | Col B |"
    const state = mdState(doc, 10) // inside Col B
    const spec = tablePrevCellSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.selection.main.anchor).toBe(2) // inside Col A
  })

  it("moves to the previous row skipping the separator row", () => {
    const doc = "| Col A | Col B |\n|---|---|\n| 1 | 2 |"
    const state = mdState(doc, doc.length - 6) // inside cell '1'
    const spec = tablePrevCellSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.lineAt(next.selection.main.anchor).text).toBe("| Col A | Col B |")
  })
})

describe("insertBlockBreakSpec (Mod-Enter escape)", () => {
  it("escapes past a multi-line block inserting a new line", () => {
    const doc = "$$\nE = mc^2\n$$"
    const state = mdState(doc, 5) // inside LaTeX formula
    const spec = insertBlockBreakSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("$$\nE = mc^2\n$$\n\n")
    expect(next.selection.main.anchor).toBe(next.doc.length)
  })
})

describe("Diagram & Heading block movement in moveBlockOrLineSpec", () => {
  it("identifies a diagram with excalidraw comment as a single atomic block", () => {
    const doc = "## Section\n\n![Diagram|large](img.svg)\n<!-- luminary:excalidraw=scene.json -->\n"
    const block = findEnclosingBlock(mdState(doc, 15), 15)
    expect(block).not.toBeNull()
    expect(block!.type).toBe("diagram")
    expect(block!.startLine).toBe(3)
    expect(block!.endLine).toBe(4)

    const commentPos = doc.indexOf("luminary:excalidraw")
    const blockFromComment = findEnclosingBlock(mdState(doc, commentPos), commentPos)
    expect(blockFromComment).not.toBeNull()
    expect(blockFromComment!.type).toBe("diagram")
    expect(blockFromComment!.startLine).toBe(3)
    expect(blockFromComment!.endLine).toBe(4)
  })

  it("moves a diagram block up past a math block atomically without breaking either", () => {
    const doc = "$$\nE = mc^2\n$$\n\n![Diagram|large](img.svg)\n<!-- luminary:excalidraw=scene.json -->"
    const diagPos = doc.indexOf("![Diagram")
    const state = mdState(doc, diagPos)
    const spec = moveBlockOrLineSpec(state, -1)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("![Diagram|large](img.svg)\n<!-- luminary:excalidraw=scene.json -->\n\n$$\nE = mc^2\n$$")
  })

  it("normalizes excessive blank lines when swapping blocks", () => {
    const doc = "| A | B |\n|---|---|\n| 1 | 2 |\n\n\n\n\n$$\nfb = f + b\n$$"
    const mathPos = doc.indexOf("fb = f + b")
    const state = mdState(doc, mathPos)
    const spec = moveBlockOrLineSpec(state, -1)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("$$\nfb = f + b\n$$\n\n| A | B |\n|---|---|\n| 1 | 2 |")
  })
})

describe("smartBackspaceSpec", () => {
  it("selects preceding image block when backspacing at start of text line instead of merging", () => {
    const doc = "![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\nThe size of the problem is straightforward."
    const line2Start = doc.indexOf("The size")
    const state = mdState(doc, line2Start)
    const spec = smartBackspaceSpec(state)
    expect(spec).not.toBeNull()
    expect(spec!.selection).toEqual({
      anchor: 0,
      head: doc.indexOf("\nThe size"),
    })
  })

  it("selects image block when cursor is at line.to of the image instead of deleting closing parenthesis", () => {
    const doc = "![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\n"
    const line1End = doc.indexOf("png)") + 4
    const state = mdState(doc, line1End)
    const spec = smartBackspaceSpec(state)
    expect(spec).not.toBeNull()
    expect(spec!.selection).toEqual({
      anchor: 0,
      head: line1End,
    })
  })

  it("deletes the entire image block and trailing newline when the image block is selected", () => {
    const doc = "![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\nThe size of the problem is straightforward."
    const line1End = doc.indexOf("\nThe size")
    const state = EditorState.create({
      doc,
      selection: { anchor: 0, head: line1End },
      extensions: [markdown({ base: markdownLanguage })],
    })
    const spec = smartBackspaceSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("The size of the problem is straightforward.")
  })

  it("removes a blank line cleanly when backspacing on empty line below an image", () => {
    const doc = "![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\n\nThe size of the problem"
    const blankLinePos = doc.indexOf("\n\n") + 1
    const state = mdState(doc, blankLinePos)
    const spec = smartBackspaceSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\nThe size of the problem")
  })
})

describe("smartDeleteSpec", () => {
  it("selects following image block when pressing delete at end of prose line instead of merging", () => {
    const doc = "Heading\n![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)"
    const headingEnd = 7
    const state = mdState(doc, headingEnd)
    const spec = smartDeleteSpec(state)
    expect(spec).not.toBeNull()
    expect(spec!.selection).toEqual({
      anchor: 8,
      head: doc.length,
    })
  })

  it("deletes image block atomically when image block is selected", () => {
    const doc = "First\n![Pasted Image|medium](__LUMINARY_IMG__/notes/img.png)\nSecond"
    const imgStart = doc.indexOf("![Pasted")
    const imgEnd = doc.indexOf("\nSecond")
    const state = EditorState.create({
      doc,
      selection: { anchor: imgStart, head: imgEnd },
      extensions: [markdown({ base: markdownLanguage })],
    })
    const spec = smartDeleteSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("First\nSecond")
  })
})

describe("indentMarkdownSpec (Tab in Markdown)", () => {
  it("indents a bullet list item by 2 spaces", () => {
    const state = mdState("- Item 1", 4)
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("  - Item 1")
    expect(next.selection.main.anchor).toBe(6)
  })

  it("indents an ordered list item by 2 spaces", () => {
    const state = mdState("1. Item 1", 5)
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("  1. Item 1")
  })

  it("indents a task list item by 2 spaces", () => {
    const state = mdState("- [ ] To do task", 6)
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("  - [ ] To do task")
  })

  it("indents multiple selected lines", () => {
    const doc = "- A\n- B\n- C"
    const state = EditorState.create({
      doc,
      selection: { anchor: 0, head: doc.length },
      extensions: [markdown({ base: markdownLanguage })],
    })
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("  - A\n  - B\n  - C")
  })

  it("delegates to tableNextCellSpec inside a table", () => {
    const doc = "| Col A | Col B |"
    const state = mdState(doc, 3)
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.selection.main.anchor).toBe(10)
  })

  it("inserts 2 spaces mid-prose", () => {
    const state = mdState("helloworld", 5)
    const spec = indentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("hello  world")
    expect(next.selection.main.anchor).toBe(7)
  })
})

describe("dedentMarkdownSpec (Shift-Tab in Markdown)", () => {
  it("dedents an indented list item by 2 spaces", () => {
    const state = mdState("  - Item 1", 6)
    const spec = dedentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- Item 1")
    expect(next.selection.main.anchor).toBe(4)
  })

  it("dedents an ordered list item", () => {
    const state = mdState("    1. Nested item", 8)
    const spec = dedentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("  1. Nested item")
  })

  it("dedents multiple selected lines", () => {
    const doc = "  - A\n  - B\n  - C"
    const state = EditorState.create({
      doc,
      selection: { anchor: 0, head: doc.length },
      extensions: [markdown({ base: markdownLanguage })],
    })
    const spec = dedentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- A\n- B\n- C")
  })

  it("delegates to tablePrevCellSpec inside a table", () => {
    const doc = "| Col A | Col B |"
    const state = mdState(doc, 10)
    const spec = dedentMarkdownSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.selection.main.anchor).toBe(2)
  })
})

describe("smartEnterSpec (Enter in lists and quotes)", () => {
  it("continues bullet list with new bullet", () => {
    const state = mdState("- Item 1", 8)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- Item 1\n- ")
  })

  it("clears empty bullet list item on Enter to exit list", () => {
    const state = mdState("- Item 1\n- ", 11)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- Item 1\n")
  })

  it("dedents empty indented bullet list item", () => {
    const state = mdState("- Item 1\n  - ", 13)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- Item 1\n- ")
  })

  it("increments ordered list number on Enter", () => {
    const state = mdState("1. First item", 13)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("1. First item\n2. ")
  })

  it("clears empty ordered list item on Enter", () => {
    const state = mdState("1. First item\n2. ", 17)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("1. First item\n")
  })

  it("continues task list on Enter", () => {
    const state = mdState("- [ ] First task", 16)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] First task\n- [ ] ")
  })

  it("clears empty task list item on Enter", () => {
    const state = mdState("- [ ] First task\n- [ ] ", 23)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] First task\n")
  })

  it("continues blockquote on Enter", () => {
    const state = mdState("> A wise quote", 14)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("> A wise quote\n> ")
  })

  it("exits blockquote on empty quote line", () => {
    const state = mdState("> A wise quote\n> ", 17)
    const spec = smartEnterSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("> A wise quote\n")
  })
})

describe("toggleLinkSpec (Mod-k)", () => {
  it("wraps selected text in [text](url) with url highlighted", () => {
    const doc = "visit Luminary now"
    const state = EditorState.create({
      doc,
      selection: { anchor: 6, head: 14 },
    })
    const spec = toggleLinkSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec)
    expect(next.doc.toString()).toBe("visit [Luminary](url) now")
    expect(next.sliceDoc(next.selection.main.anchor, next.selection.main.head)).toBe("url")
  })

  it("unwraps existing [text](url) link", () => {
    const doc = "visit [Luminary](https://luminary.app) now"
    const start = doc.indexOf("[Luminary")
    const end = doc.indexOf("now") - 1
    const state = EditorState.create({
      doc,
      selection: { anchor: start, head: end },
    })
    const spec = toggleLinkSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec)
    expect(next.doc.toString()).toBe("visit Luminary now")
  })
})

describe("toggleCheckboxSpec", () => {
  it("converts bullet list item to checkbox", () => {
    const state = mdState("- Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] Item 1")
  })

  it("converts ordered list item to checkbox", () => {
    const state = mdState("1. Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("1. [ ] Item 1")
  })

  it("toggles checkbox from unchecked to checked", () => {
    const state = mdState("- [ ] Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [x] Item 1")
  })

  it("toggles checkbox from checked to unchecked", () => {
    const state = mdState("- [x] Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] Item 1")
  })

  it("does nothing when not on a list item", () => {
    const state = mdState("Some text", 5)
    const spec = toggleCheckboxSpec(state)
    expect(spec).toBeNull()
  })

  it("does nothing when there's a selection", () => {
    const state = EditorState.create({ doc: "Some text", selection: { anchor: 0, head: 4 } })
    const spec = toggleCheckboxSpec(state)
    expect(spec).toBeNull()
  })

  it("toggles a numbered task it made, instead of adding a second box", () => {
    const state = mdState("1. [ ] Item 1", 8)
    const next = apply(state, toggleCheckboxSpec(state)!)
    expect(next.doc.toString()).toBe("1. [x] Item 1")
    expect(apply(next, toggleCheckboxSpec(next)!).doc.toString()).toBe("1. [ ] Item 1")
  })
})

describe("toggleCheckboxSpec", () => {
  it("converts bullet list item to checkbox", () => {
    const state = mdState("- Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] Item 1")
  })

  it("converts ordered list item to checkbox", () => {
    const state = mdState("1. Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("1. [ ] Item 1")
  })

  it("toggles checkbox from unchecked to checked", () => {
    const state = mdState("- [ ] Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [x] Item 1")
  })

  it("toggles checkbox from checked to unchecked", () => {
    const state = mdState("- [x] Item 1", 8)
    const spec = toggleCheckboxSpec(state)
    expect(spec).not.toBeNull()
    const next = apply(state, spec!)
    expect(next.doc.toString()).toBe("- [ ] Item 1")
  })

  it("does nothing when not on a list item", () => {
    const state = mdState("Some text", 5)
    const spec = toggleCheckboxSpec(state)
    expect(spec).toBeNull()
  })

  it("does nothing when there's a selection", () => {
    const state = EditorState.create({ doc: "Some text", selection: { anchor: 0, head: 4 } })
    const spec = toggleCheckboxSpec(state)
    expect(spec).toBeNull()
  })
})


describe("pasteMarkdownSpec", () => {
  const table = { markdown: "| a | b |\n| - | - |\n| 1 | 2 |", block: true }
  function paste(doc: string, cursor: number, pasted: { markdown: string; block: boolean }): string | null {
    const state = mdState(doc, cursor)
    const spec = pasteMarkdownSpec(state, pasted)
    return spec ? apply(state, spec).doc.toString() : null
  }

  it("puts a block on its own lines", () => {
    expect(paste("Intro text", "Intro".length, table)).toBe("Intro\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n text")
  })

  it("keeps a single paragraph on the caret's line", () => {
    expect(paste("See here.", "See ".length, { markdown: "**this**", block: false })).toBe("See **this**here.")
  })

  it("defers to the plain text inside code", () => {
    expect(paste("```\ncode\n```", "```\nco".length, table)).toBeNull()
    expect(paste("run `ma` now", "run `ma".length, { markdown: "**x**", block: false })).toBeNull()
  })

  it("lands a block after a table instead of splitting its rows", () => {
    const doc = "| x | y |\n| - | - |\n| 3 | 4 |\n\nAfter"
    expect(paste(doc, "| x".length, table)).toBe(
      "| x | y |\n| - | - |\n| 3 | 4 |\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter",
    )
  })

  it("escapes pipes pasted inline into a table cell", () => {
    const doc = "| x | y |\n| - | - |\n| 3 | 4 |"
    expect(paste(doc, doc.length - 3, { markdown: "a | b", block: false })).toBe("| x | y |\n| - | - |\n| 3 | a \\| b4 |")
  })
})
