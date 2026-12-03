// Recharts' default tooltip is a white box that stays white in dark mode. This one uses the
// tokens; the value leads and a short stroke of the series colour names the series.
// Drop-in for <Tooltip/>: same props, so callers keep their formatter / labelFormatter.

import { Tooltip } from "recharts"
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent"
import type { TooltipContentProps, TooltipProps } from "recharts/types/component/Tooltip"

/** Series colour n (1-8) from the chart palette; SVG attributes cannot take a Tailwind class. */
export const chartColor = (n: number) => `hsl(var(--lum-chart-${n}))`

/** Grid and axis styling shared by every bar and line chart. */
export const CHART_GRID = { strokeDasharray: "3 3", stroke: "hsl(var(--lum-hairline))" } as const
export const CHART_TICK = { fontSize: 11, fill: "hsl(var(--lum-ink-2))" } as const

function ChartTooltipContent({
  active,
  payload,
  label,
  formatter,
  labelFormatter,
}: TooltipContentProps<ValueType, NameType>) {
  if (!active || !payload?.length) return null

  const heading = labelFormatter ? labelFormatter(label, payload) : label

  return (
    <div className="rounded-md border border-hairline bg-raised px-3 py-2 shadow-overlay">
      {heading != null && heading !== "" && (
        <div className="mb-1.5 text-caption font-medium text-ink-1">{heading}</div>
      )}
      <div className="flex flex-col gap-1">
        {payload.map((entry, i) => {
          // A formatter may return the value alone or a [value, name] pair.
          const formatted = formatter
            ? formatter(entry.value, entry.name, entry, i, payload)
            : entry.value
          const [value, name] = Array.isArray(formatted)
            ? [formatted[0], formatted[1]]
            : [formatted, entry.name]
          return (
            <div key={i} className="flex items-baseline gap-2 text-caption">
              <span
                className="h-0.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: entry.color }}
              />
              <span className="font-semibold tabular-nums text-ink-1">{value ?? "—"}</span>
              {name != null && name !== "" && <span className="text-ink-2">{name}</span>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ChartTooltip(props: TooltipProps<ValueType, NameType>) {
  return (
    <Tooltip
      content={ChartTooltipContent}
      cursor={{ fill: "hsl(var(--lum-hover))" }}
      wrapperStyle={{ outline: "none" }}
      {...props}
    />
  )
}
