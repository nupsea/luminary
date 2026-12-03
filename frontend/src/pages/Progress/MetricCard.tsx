import { Info } from "lucide-react"
import { useState } from "react"

import { IconButton } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import type { components } from "@/types/api"

import { formatMetric } from "./formatMetric"

type Metric = components["schemas"]["Metric"]

/**
 * One measured number with its definition and basis on request. A metric that
 * could not be computed shows an em dash, and its basis says why.
 */
export function MetricCard({
  label,
  metric,
  icon: Icon,
  loading,
}: {
  label: string
  metric: Metric | undefined
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  loading: boolean
}) {
  const [open, setOpen] = useState(false)
  const absent = !loading && (!metric || metric.value === null)

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-hairline bg-raised px-3 py-2.5 sm:gap-2 sm:px-4 sm:py-3">
      <div className="flex min-h-6 items-start gap-2">
        {/* At two columns on a phone the label needs the icon's width. */}
        <Icon aria-hidden className="mt-px size-4 shrink-0 text-ink-3 max-sm:hidden" />
        <span className="lum-eyebrow min-w-0 leading-snug">{label}</span>
        {metric && (
          <IconButton
            label={`How ${label} is measured`}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="-my-1 -mr-1.5 ml-auto size-7 text-ink-3 [&_svg]:size-3.5"
          >
            <Info aria-hidden />
          </IconButton>
        )}
      </div>

      {loading ? (
        <Skeleton className="h-7 w-16" />
      ) : (
        <span className={cn("text-h2 font-semibold tabular-nums", absent ? "text-ink-3" : "text-ink-1")}>
          {formatMetric(metric)}
        </span>
      )}

      {open && metric && (
        <div className="flex flex-col gap-1 border-t border-hairline pt-2 text-caption text-ink-2">
          <p>{metric.definition}</p>
          <p className="text-ink-1">{metric.basis}</p>
        </div>
      )}
    </div>
  )
}
