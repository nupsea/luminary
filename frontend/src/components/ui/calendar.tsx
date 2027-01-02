import { ChevronLeft, ChevronRight } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { addMonths, dayAfterKey, monthGrid, sameDay } from "@/lib/noteDates"
import { cn } from "@/lib/utils"
import { IconButton } from "./button"

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

const longDay = (day: Date) =>
  day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })

/** One month to pick a day from: arrows move by day and week, Page Up and Down by month. */
export function Calendar({
  selected,
  onSelect,
  touch = false,
}: {
  selected: Date
  onSelect: (day: Date) => void
  /** Cells a thumb can hit. */
  touch?: boolean
}) {
  const [at, setAt] = useState(selected)
  const grid = useRef<HTMLDivElement>(null)
  const today = new Date()

  // The focus follows the day the keys are on, and starts on the selected one.
  const followFocus = useRef(true)
  useEffect(() => {
    if (!followFocus.current) return
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })
  }, [at])

  const turn = (months: number) => {
    followFocus.current = false
    setAt(addMonths(at, months))
  }

  const cell = touch ? "size-11" : "size-8"
  return (
    <div>
      <div className="flex items-center justify-between">
        <IconButton label="Previous month" tooltip={false} onClick={() => turn(-1)}>
          <ChevronLeft />
        </IconButton>
        <span aria-live="polite" className="text-ui font-medium text-ink-1">
          {at.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </span>
        <IconButton label="Next month" tooltip={false} onClick={() => turn(1)}>
          <ChevronRight />
        </IconButton>
      </div>
      <div aria-hidden className="grid grid-cols-7">
        {WEEKDAYS.map((day) => (
          <span key={day} className={cn(cell, "flex items-center justify-center text-caption text-ink-3")}>
            {day.slice(0, 2)}
          </span>
        ))}
      </div>
      <div
        ref={grid}
        role="group"
        aria-label="Days"
        className="grid grid-cols-7"
        onKeyDown={(e) => {
          const next = dayAfterKey(at, e.key)
          if (!next) return
          e.preventDefault()
          followFocus.current = true
          setAt(next)
        }}
      >
        {monthGrid(at).map((day) => {
          const chosen = sameDay(day, selected)
          return (
            <button
              key={day.getTime()}
              type="button"
              tabIndex={sameDay(day, at) ? 0 : -1}
              aria-label={longDay(day)}
              aria-pressed={chosen}
              aria-current={sameDay(day, today) ? "date" : undefined}
              onClick={() => onSelect(day)}
              className={cn(
                cell,
                "flex items-center justify-center rounded-md border border-transparent text-ui tabular-nums",
                day.getMonth() === at.getMonth() ? "text-ink-1" : "text-ink-3",
                sameDay(day, today) && "border-line-strong",
                chosen ? "bg-action font-semibold text-action-fg" : "hover:bg-hover",
              )}
            >
              {day.getDate()}
            </button>
          )
        })}
      </div>
    </div>
  )
}
