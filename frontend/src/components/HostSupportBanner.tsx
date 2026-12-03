// The support boundary, stated once, wherever the user is. Not dismissible: hidden,
// an unsupported host just looks like a broken product. Names the work the SAVED
// mode refuses and never switches the mode itself (I-16). A model split between card
// and processor is supported but slower, and says so (#156). An unbounded prompt cache
// names its fix (I-64).

import { useQuery } from "@tanstack/react-query"
import { AlertTriangle } from "lucide-react"

import { useHostVerdict } from "@/hooks/useHostVerdict"
import { hostNotice, isSplit, promptCacheNotice, splitNotice } from "@/lib/engineModes"
import { fetchRouting } from "@/lib/llmRouting"

export function HostSupportBanner() {
  const host = useHostVerdict()
  const { data: routing } = useQuery({
    queryKey: ["llm-routing"],
    queryFn: () => fetchRouting(),
    enabled: host?.supported === false || isSplit(host),
  })

  const text = hostNotice(host, routing) ?? splitNotice(host, routing) ?? promptCacheNotice(host)
  if (!text) return null

  return (
    <div
      role="status"
      className="mx-4 mt-2 flex shrink-0 items-start gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-caption text-caution-fg"
    >
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      <span className="flex-1">
        {/* Backticked text is a command to copy. */}
        {text.split("`").map((part, i) =>
          i % 2 ? (
            <code key={i} className="rounded-sm bg-caution/15 px-1 font-mono">
              {part}
            </code>
          ) : (
            part
          ),
        )}
      </span>
    </div>
  )
}
