/** A note's text and selection at one moment. */
export interface Snapshot {
  text: string
  sel: [number, number]
}

// Keystrokes closer together than this are one step to undo, as a notes app takes a typed word.
const TYPING_GAP_MS = 1000
const LIMIT = 200

/**
 * The note's own undo and redo. WebKit folds the bar's edits into the typing around them, so
 * its undo could take back a whole note at once; here each bar action is its own step.
 */
export class EditHistory {
  private past: Snapshot[] = []
  private future: Snapshot[] = []
  private typingSince = -Infinity

  /** Keeps the note as it was before a change. Typing within the gap of the last keystroke joins its step. */
  record(before: Snapshot, now: number, typing: boolean) {
    if (typing && now - this.typingSince < TYPING_GAP_MS) {
      this.typingSince = now
      return
    }
    this.past.push(before)
    if (this.past.length > LIMIT) this.past.shift()
    this.future = []
    this.typingSince = typing ? now : -Infinity
  }

  undo(current: Snapshot): Snapshot | null {
    const back = this.past.pop()
    if (!back) return null
    this.future.push(current)
    this.typingSince = -Infinity
    return back
  }

  redo(current: Snapshot): Snapshot | null {
    const ahead = this.future.pop()
    if (!ahead) return null
    this.past.push(current)
    this.typingSince = -Infinity
    return ahead
  }
}
