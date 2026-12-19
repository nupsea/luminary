/**
 * Keep `**`, `*`, `_` and `~~` working beside the reader's `<mark>` tags.
 *
 * Marks are inserted into the Markdown source, and a tag's `<` or `>` counts as
 * punctuation to CommonMark. Beside a delimiter run that can take away the side
 * the run was using, so `**alpha**beta` marked on "alpha" lost its closer and
 * rendered literal asterisks (#614). Such a tag moves to the run's other edge,
 * and only when the run keeps its role there: moving every tag broke openers.
 */

const MARK_TAG = /<mark\b[^>]*>|<\/mark>/g
const DELIMITERS = new Set(["*", "_", "~"])
const WHITESPACE = /\s/u
const PUNCTUATION = /[\p{P}\p{S}]/u
// What a tag puts beside a run: any punctuation behaves the same in these rules.
const TAG_CHAR = ">"

type Role = "open" | "close"

interface Run {
  start: number
  end: number
  marker: string
}

function isWs(ch: string | undefined): boolean {
  return ch === undefined || WHITESPACE.test(ch)
}

function isPunct(ch: string | undefined): boolean {
  return ch !== undefined && PUNCTUATION.test(ch)
}

/** CommonMark's can-open and can-close for a run of `marker` between `before` and `after`. */
function sides(marker: string, before: string | undefined, after: string | undefined) {
  const left = !isWs(after) && (!isPunct(after) || isWs(before) || isPunct(before))
  const right = !isWs(before) && (!isPunct(before) || isWs(after) || isPunct(after))
  if (marker !== "_") return { open: left, close: right }
  return { open: left && (!right || isPunct(before)), close: right && (!left || isPunct(after)) }
}

function runsOf(plain: string): Run[] {
  const runs: Run[] = []
  let i = 0
  while (i < plain.length) {
    if (!DELIMITERS.has(plain[i])) {
      i++
      continue
    }
    let end = i + 1
    while (end < plain.length && plain[end] === plain[i]) end++
    runs.push({ start: i, end, marker: plain[i] })
    i = end
  }
  return runs
}

/** Which side each run plays, by the delimiter pairing CommonMark does, per paragraph. */
function rolesOf(plain: string, runs: Run[]): Map<number, Role> {
  const roles = new Map<number, Role>()
  let openers: Run[] = []
  let lastEnd = 0
  for (const run of runs) {
    if (plain.slice(lastEnd, run.start).includes("\n\n")) openers = []
    lastEnd = run.end
    const s = sides(run.marker, plain[run.start - 1], plain[run.end])
    let match = -1
    if (s.close) {
      for (let k = openers.length - 1; k >= 0 && match < 0; k--) {
        if (openers[k].marker === run.marker) match = k
      }
    }
    if (match >= 0) {
      roles.set(openers[match].start, "open")
      roles.set(run.start, "close")
      openers = openers.slice(0, match)
    } else if (s.open) {
      openers.push(run)
    }
  }
  return roles
}

export function keepEmphasisBesideMarks(marked: string): string {
  const tags: { at: number; text: string }[] = []
  let plain = ""
  let cursor = 0
  for (const m of marked.matchAll(MARK_TAG)) {
    plain += marked.slice(cursor, m.index)
    tags.push({ at: plain.length, text: m[0] })
    cursor = m.index + m[0].length
  }
  if (tags.length === 0) return marked
  plain += marked.slice(cursor)

  const runs = runsOf(plain)
  const roles = rolesOf(plain, runs)
  const runEndingAt = new Map(runs.map((r) => [r.end, r]))
  const runStartingAt = new Map(runs.map((r) => [r.start, r]))

  // Whether a tag at `at` leaves each run beside it the side it plays.
  const keepsRoles = (at: number): boolean => {
    for (const [run, tagAfter] of [[runEndingAt.get(at), true], [runStartingAt.get(at), false]] as const) {
      const role = run && roles.get(run.start)
      if (!run || !role) continue
      const s = sides(
        run.marker,
        tagAfter ? plain[run.start - 1] : TAG_CHAR,
        tagAfter ? TAG_CHAR : plain[run.end],
      )
      if (!s[role]) return false
    }
    return true
  }

  const positions = [...new Set(tags.map((t) => t.at))]
  const moved = new Map<number, number>()
  positions.forEach((at, idx) => {
    if (keepsRoles(at)) return
    const lo = idx > 0 ? positions[idx - 1] : -1
    const hi = idx < positions.length - 1 ? positions[idx + 1] : plain.length + 1
    const candidates = [runEndingAt.get(at)?.start, runStartingAt.get(at)?.end]
    const to = candidates.find((c) => c !== undefined && c > lo && c < hi && keepsRoles(c))
    if (to !== undefined) moved.set(at, to)
  })
  if (moved.size === 0) return marked

  const placed = tags.map((t, order) => ({ ...t, at: moved.get(t.at) ?? t.at, order }))
  placed.sort((a, b) => a.at - b.at || a.order - b.order)
  let out = ""
  let from = 0
  for (const t of placed) {
    out += plain.slice(from, t.at) + t.text
    from = t.at
  }
  return out + plain.slice(from)
}
