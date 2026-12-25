import type { PhoneNote } from "./outbox"

export function noteStatus(note: PhoneNote): string | null {
  if (note.error) return `Not sent: ${note.error}`
  return note.unsent ? "Not sent yet" : null
}

export async function copy(text: string, setError: (e: string) => void) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    setError("The text could not be copied. Select it and copy it instead.")
  }
}

const MARKUP = /^\s*(#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )/

/** A line as the list shows it: no list or heading marker, no emphasis, a link's label only. */
function plain(line: string): string {
  return line
    .replace(MARKUP, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .trim()
}

/** The list's two lines for a note: its title, or else its first line, and the line after. */
export function noteSummary(note: { title: string | null; content: string }): { label: string; preview: string } {
  const lines = note.content.split("\n").map(plain).filter(Boolean)
  const title = note.title?.trim()
  if (title) return { label: title, preview: lines[0] ?? "" }
  return { label: lines[0] ?? "Untitled", preview: lines[1] ?? "" }
}

/** The time today, else the day; the year only when it is not this one. */
export function shortDate(iso: string, now = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  }
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric"
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year })
}
