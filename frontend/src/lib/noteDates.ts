/**
 * Dates a note carries as plain text, "Sat, 2 Jan 2027" or "Sat, 2 Jan 2027, 21:55", so they
 * read the same in the preview, on the phone, in search and in an export. Only this form is
 * recognised: a date typed or quoted any other way is left alone.
 */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

const NOTE_DATE = new RegExp(
  `\\b(?:${DAYS.join("|")}), (\\d{1,2}) (${MONTHS.join("|")}) (\\d{4})(?:, (\\d{2}):(\\d{2}))?(?!\\d)`,
  "g",
)

export interface NoteDate {
  from: number
  to: number
  date: Date
  hasTime: boolean
}

const two = (n: number) => String(n).padStart(2, "0")

/** "21:55", as the note and a time input both write it. */
export function clock(date: Date): string {
  return `${two(date.getHours())}:${two(date.getMinutes())}`
}

export function formatNoteDate(date: Date, withTime = false): string {
  const day = `${DAYS[date.getDay()]}, ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`
  return withTime ? `${day}, ${clock(date)}` : day
}

/** Every real date in *text*, with its offsets; "31 Feb" and "25:00" are not dates. */
export function noteDatesIn(text: string): NoteDate[] {
  const found: NoteDate[] = []
  for (const m of text.matchAll(NOTE_DATE)) {
    const [day, year, hour, minute] = [Number(m[1]), Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)]
    const date = new Date(2000, 0, 1, hour, minute)
    date.setFullYear(year, MONTHS.indexOf(m[2]), day)
    if (date.getDate() !== day || hour > 23 || minute > 59) continue
    found.push({ from: m.index, to: m.index + m[0].length, date, hasTime: m[4] !== undefined })
  }
  return found
}

/** *day* at the time of *time*. */
export function onDay(time: Date, day: Date): Date {
  const next = new Date(time)
  next.setFullYear(day.getFullYear(), day.getMonth(), day.getDate())
  return next
}

/** The six weeks a month's calendar shows, from Monday, neighbours included. */
export function monthGrid(month: Date): Date[] {
  const first = new Date(month)
  first.setHours(12, 0, 0, 0)
  first.setDate(1)
  const lead = (first.getDay() + 6) % 7
  return Array.from({ length: 42 }, (_, i) => {
    const day = new Date(first)
    day.setDate(1 - lead + i)
    return day
  })
}

export function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** The day a calendar key moves to, or null for a key that is not the calendar's. */
export function dayAfterKey(day: Date, key: string): Date | null {
  const next = new Date(day)
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[key]
  if (step) {
    next.setDate(day.getDate() + step)
    return next
  }
  if (key !== "PageUp" && key !== "PageDown") return null
  return addMonths(day, key === "PageUp" ? -1 : 1)
}

/** The same day *count* months on, or the month's last day where it has no such day. */
export function addMonths(day: Date, count: number): Date {
  const next = new Date(day)
  next.setDate(1)
  next.setMonth(day.getMonth() + count)
  const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
  next.setDate(Math.min(day.getDate(), last))
  return next
}
