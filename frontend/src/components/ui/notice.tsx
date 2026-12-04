import { cn } from "@/lib/utils"

const TONE = {
  positive: "border-positive/40 bg-positive-soft text-positive-fg",
  caution: "border-caution/40 bg-caution-soft text-caution-fg",
  negative: "border-negative/40 bg-negative-soft text-negative-fg",
  info: "border-info/40 bg-info-soft text-info-fg",
} as const

interface NoticeProps extends React.ComponentProps<"div"> {
  tone?: keyof typeof TONE
  /** A control after the message, e.g. Retry. */
  action?: React.ReactNode
}

/** A message scoped to the section it sits in: a failed load, a warning, a hint. */
export function Notice({ tone = "caution", action, className, children, ...props }: NoticeProps) {
  return (
    <div
      role={tone === "info" ? "status" : "alert"}
      className={cn("flex items-center gap-3 rounded-lg border px-3 py-2 text-ui", TONE[tone], className)}
      {...props}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  )
}
