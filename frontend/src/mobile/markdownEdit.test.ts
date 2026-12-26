import { describe, expect, it } from "vitest"

import { apply, type Edit, insertLink, listBreak, toggleBlock, toggleInline, toggleTask } from "./markdownEdit"

/** The text after the edit, with the selection drawn as [ and ] (a caret as |). */
function show(text: string, edit: Edit): string {
  const out = apply(text, edit)
  if (edit.selStart === edit.selEnd) return out.slice(0, edit.selStart) + "|" + out.slice(edit.selStart)
  return out.slice(0, edit.selStart) + "[" + out.slice(edit.selStart, edit.selEnd) + "]" + out.slice(edit.selEnd)
}

describe("toggleInline", () => {
  it("wraps the selection and keeps it selected", () => {
    expect(show("a word here", toggleInline("a word here", 2, 6, "bold"))).toBe("a **[word]** here")
  })

  it("opens an empty pair at a caret", () => {
    expect(show("ab", toggleInline("ab", 1, 1, "italic"))).toBe("a*|*b")
  })

  it("unwraps a selection already inside the markers", () => {
    expect(show("a **word** b", toggleInline("a **word** b", 4, 8, "bold"))).toBe("a [word] b")
  })

  it("unwraps a selection that includes the markers", () => {
    expect(show("`x` y", toggleInline("`x` y", 0, 3, "code"))).toBe("[x] y")
  })

  it("makes bold text italic too, instead of taking one of its asterisks", () => {
    expect(show("**eggs**", toggleInline("**eggs**", 2, 6, "italic"))).toBe("***[eggs]***")
    expect(show("***eggs***", toggleInline("***eggs***", 3, 7, "italic"))).toBe("**[eggs]**")
  })

  it("takes bold off bold italic text, keeping the italic", () => {
    expect(show("***eggs***", toggleInline("***eggs***", 3, 7, "bold"))).toBe("*[eggs]*")
  })

  it("makes italic text bold, and leaves a selected bold word bold when italic is added", () => {
    expect(show("*eggs*", toggleInline("*eggs*", 1, 5, "bold"))).toBe("***[eggs]***")
    expect(apply("**eggs**", toggleInline("**eggs**", 0, 8, "italic"))).toBe("***eggs***")
  })
})

describe("toggleBlock", () => {
  it("prefixes the caret's line and keeps the caret in its text", () => {
    expect(show("one\ntwo", toggleBlock("one\ntwo", 6, 6, "bullet"))).toBe("one\n- tw|o")
  })

  it("removes the prefix when the line already has it", () => {
    expect(show("- one", toggleBlock("- one", 5, 5, "bullet"))).toBe("one|")
  })

  it("replaces another kind's prefix instead of stacking", () => {
    expect(apply("- [ ] task", toggleBlock("- [ ] task", 3, 3, "numbered"))).toBe("1. task")
    expect(apply("## Title", toggleBlock("## Title", 4, 4, "quote"))).toBe("> Title")
  })

  it("numbers each selected line and selects them", () => {
    const text = "a\nb\nc"
    expect(show(text, toggleBlock(text, 0, 5, "numbered"))).toBe("[1. a\n2. b\n3. c]")
  })

  it("keeps indentation, so a nested item stays nested", () => {
    expect(apply("  item", toggleBlock("  item", 6, 6, "task"))).toBe("  - [ ] item")
  })

  it("prefixes an empty line", () => {
    expect(show("a\n", toggleBlock("a\n", 2, 2, "heading"))).toBe("a\n## |")
  })
})

describe("insertLink", () => {
  it("uses the selection as the label and selects the address", () => {
    expect(show("see docs", insertLink("see docs", 4, 8))).toBe("see [docs]([https://])")
  })
})

describe("listBreak", () => {
  /** Presses Enter at the caret (|) and returns the text, or null for a plain newline. */
  function enter(withCaret: string): string | null {
    const at = withCaret.indexOf("|")
    const text = withCaret.replace("|", "")
    const edit = listBreak(text, at, at)
    return edit && show(text, edit)
  }

  it("carries a bullet to the next line", () => {
    expect(enter("- milk|")).toBe("- milk\n- |")
  })

  it("splits an item at the caret", () => {
    expect(enter("- mi|lk")).toBe("- mi\n- |lk")
  })

  it("counts a numbered list on", () => {
    expect(enter("1. one\n2. two|")).toBe("1. one\n2. two\n3. |")
  })

  it("starts a ticked task's next line unticked", () => {
    expect(enter("  - [x] done|")).toBe("  - [x] done\n  - [ ] |")
  })

  it("ends the list on an empty item", () => {
    expect(enter("- one\n- |")).toBe("- one\n|")
  })

  it("is a plain newline outside a list, inside a marker, or over a selection", () => {
    expect(enter("plain|")).toBeNull()
    expect(enter("-| item")).toBeNull()
    expect(listBreak("- a b", 2, 4)).toBeNull()
  })
})

describe("toggleTask", () => {
  const text = "- [ ] one\n```\n- [ ] in code\n```\n1. [x] two"

  it("ticks the nth task the page shows, skipping code", () => {
    expect(toggleTask(text, 0)).toBe(text.replace("- [ ] one", "- [x] one"))
    expect(toggleTask(text, 1)).toBe(text.replace("1. [x] two", "1. [ ] two"))
  })

  it("is null past the last task", () => {
    expect(toggleTask(text, 2)).toBeNull()
  })
})
