import { describe, expect, it } from "vitest"
import { katexParses, rescueOrphanMath } from "./orphanMath"

describe("rescueOrphanMath", () => {
  it("opens a closer with no opener and puts back the missing \\begin", () => {
    const md = "Then\n\nb_t &= \\frac{a}{b}, \\\\\nc_t &= x,\\end{aligned}$$\n\nNext."
    expect(rescueOrphanMath(md)).toBe(
      "Then\n\n$$\n\\begin{aligned}\nb_t &= \\frac{a}{b}, \\\\\nc_t &= x,\\end{aligned}\n$$\n\nNext.",
    )
  })

  it("keeps a \\begin that is there", () => {
    const md = "\\begin{aligned}\n  E[o_i] &= 0, \\end{aligned}$$"
    expect(rescueOrphanMath(md)).toBe("$$\n\\begin{aligned}\n  E[o_i] &= 0, \\end{aligned}\n$$")
  })

  it("dedents a formula that would read as indented code", () => {
    const md = "loss:\n\n    \\partial_{w} L = 0\n    \\textrm{ and hence }\n    X^\\top y = X^\\top X w.\n\\end{aligned}$$\n\nSolving"
    expect(rescueOrphanMath(md)).toBe(
      "loss:\n\n$$\n\\begin{aligned}\n    \\partial_{w} L = 0\n    \\textrm{ and hence }\n    X^\\top y = X^\\top X w.\n\\end{aligned}\n$$\n\nSolving",
    )
  })

  it("wraps a closer with no environment", () => {
    expect(rescueOrphanMath("\\int \\int l(x, y) \\;dx dy.$$")).toBe("$$\n\\int \\int l(x, y) \\;dx dy.\n$$")
  })

  it("wraps a bare math environment with no dollars", () => {
    const md = "\\begin{bmatrix}\n1 & 2\n\\end{bmatrix}"
    expect(rescueOrphanMath(md)).toBe(`$$\n${md}\n$$`)
  })

  it("allows the sentence's full stop after the environment", () => {
    const md = "\\begin{bmatrix} v \\\\ x \\end{bmatrix} = R \\begin{bmatrix} v \\end{bmatrix}."
    expect(rescueOrphanMath(md)).toBe(`$$\n${md}\n$$`)
  })

  it("leaves math that already renders alone", () => {
    const md = "$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$\n\nand $x$ here, $$y$$ too."
    expect(rescueOrphanMath(md)).toBe(md)
  })

  it("leaves code, prose, lists and non-math environments alone", () => {
    const cases = [
      "```latex\n\\begin{aligned}\na\n\\end{aligned}$$\n```",
      "    \\begin{aligned}\n    a\n    \\end{aligned}",
      "\\begin{document}\nHi\n\\end{document}",
      "where the loss over every training example is \\sum_i l_i.$$",
      "- \\alpha + \\beta$$",
      "It costs $5, or $$",
      "a \\end{document}$$",
    ]
    for (const md of cases) expect(rescueOrphanMath(md)).toBe(md)
  })
})

describe("katexParses", () => {
  it("accepts TeX and refuses shell text that paired its dollars", () => {
    expect(katexParses("\\frac{a}{b}")).toBe(true)
    expect(katexParses("x^2")).toBe(true)
    expect(katexParses('match: { family: "Sharks" } },')).toBe(false)
    expect(katexParses("{FLINK_VERSION}-bin-scala_")).toBe(false)
  })
})
