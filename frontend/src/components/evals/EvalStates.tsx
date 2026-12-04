// Loading, error and empty states shared by the Quality tabs (I-10).

import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"

export function EvalSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-6 w-full" />
      ))}
    </div>
  )
}

export function EvalError({ error, what = "eval runs" }: { error: unknown; what?: string }) {
  return (
    <Notice tone="negative">
      Could not load {what}: {error instanceof Error ? error.message : "unknown error"}
    </Notice>
  )
}

export function EvalEmpty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-hairline p-6 text-center text-ui text-ink-2">{children}</p>
  )
}
