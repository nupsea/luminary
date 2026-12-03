// Raising an issue with the environment already filled in.
//
// Reports arrived without the information needed to reproduce them, and asking
// for it cost a round trip every time (nupsea/luminary#41). The block comes
// from the backend rather than the desktop shell: the UI is served from the
// backend's own origin, where Tauri IPC is not granted, and a browser or Docker
// install has no shell to ask.

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, Copy, ExternalLink } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet } from "@/lib/apiClient"

const REPO = "nupsea/luminary"

const fetchReport = () => apiGet<{ environment: string }>("/setup/report")

function issueUrl(environment: string): string {
  const params = new URLSearchParams({
    template: "bug_report.yml",
    title: "[Bug]: ",
    env_info: environment,
  })
  return `https://github.com/${REPO}/issues/new?${params.toString()}`
}

export function ReportIssue() {
  const { data, isLoading, isError } = useQuery({
    queryKey: ["setup", "report"],
    queryFn: fetchReport,
    staleTime: 60_000,
  })
  const [copied, setCopied] = useState(false)

  async function copy() {
    if (!data) return
    try {
      await navigator.clipboard.writeText(data.environment)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Couldn't copy — select the text and copy it manually.")
    }
  }

  if (isLoading) return <Skeleton className="h-28 w-full" />
  if (isError || !data) {
    return (
      <p className="text-caption text-ink-2">
        Couldn't read the environment details. You can still open an issue at{" "}
        <a
          href={`https://github.com/${REPO}/issues/new/choose`}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          github.com/{REPO}
        </a>
        .
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <pre className="max-h-40 overflow-auto rounded-md border border-hairline bg-sunken p-2 font-mono text-caption text-ink-2">
        {data.environment}
      </pre>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={issueUrl(data.environment)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center gap-2 rounded-md bg-action px-3 text-ui font-semibold text-action-fg hover:bg-action/90"
        >
          <ExternalLink aria-hidden className="size-4" /> Report an issue
        </a>
        <Button onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy details"}
        </Button>
      </div>
      <p className="text-caption text-ink-2">
        Opens a prefilled form on GitHub — nothing is sent until you press Submit there. Your
        home folder and account name are replaced before this is shown.
      </p>
    </div>
  )
}
