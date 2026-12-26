// This computer's Tailscale name, which turns on reaching it from a phone (#535). Off until set.
// The backend reads Tailscale on this computer, so the name is offered and what is still
// missing (HTTPS certificates, `tailscale serve`) is named with its fix.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPut, detailFromError } from "@/lib/apiClient"
import { serveCommand } from "@/lib/pairingReach"
import type { components } from "@/types/api"

type RemoteAccess = components["schemas"]["RemoteAccessResponse"]

const REMOTE_KEY = ["devices", "remote"]
const TAILSCALE_DNS = "https://login.tailscale.com/admin/dns"

export function PhoneAccess() {
  const queryClient = useQueryClient()
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: REMOTE_KEY,
    queryFn: () => apiGet<RemoteAccess>("/devices/remote"),
  })
  const [draft, setDraft] = useState("")
  const [typing, setTyping] = useState(false)
  const save = useMutation({
    mutationFn: (host: string) => apiPut<RemoteAccess>("/devices/remote", { host }),
    onSuccess: (next) => {
      queryClient.setQueryData(REMOTE_KEY, next)
      setDraft("")
      setTyping(false)
    },
  })

  if (isLoading) return <Skeleton className="h-16 w-full" />
  if (isError || !data) return <Notice tone="negative">Couldn't load phone access.</Notice>

  const detected = data.tailscale_name
  const renamed = data.host && detected && detected !== data.host

  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui font-medium text-ink-1">Reach from your phone</p>

      {data.host ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-caption text-ink-2">
            Phones on your tailnet reach <span className="select-all font-mono text-ink-1">{data.server}</span>
          </p>
          <Button variant="ghost" onClick={() => save.mutate("")} disabled={save.isPending}>
            Turn off
          </Button>
        </div>
      ) : detected && !typing ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-caption text-ink-2">
            This computer is <span className="font-mono text-ink-1">{detected}</span> on Tailscale.
          </p>
          <Button onClick={() => save.mutate(detected)} disabled={save.isPending}>
            Turn on
          </Button>
          <Button variant="ghost" onClick={() => setTyping(true)}>
            Use another name
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate(draft)
          }}
        >
          <Input
            className="w-72 max-sm:w-full"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="this-computer.tail1234.ts.net"
            aria-label="This computer's Tailscale name"
            autoCapitalize="none"
            spellCheck={false}
          />
          <Button type="submit" disabled={!draft.trim() || save.isPending}>
            Turn on
          </Button>
        </form>
      )}

      {renamed && (
        <Notice tone="caution">
          Tailscale now calls this computer <span className="font-mono">{detected}</span>, so phones cannot
          reach <span className="font-mono">{data.host}</span>.{" "}
          <Button variant="ghost" onClick={() => save.mutate(detected)} disabled={save.isPending}>
            Use {detected}
          </Button>
        </Notice>
      )}
      {save.isError && (
        <Notice tone="negative">{detailFromError(save.error, "Could not save the address").message}</Notice>
      )}

      <Readiness data={data} onCheck={() => void refetch()} checking={isFetching} />

      {!data.host && data.from_environment.length > 0 && (
        <p className="text-caption text-ink-2">
          Also answering to {data.from_environment.join(", ")} (LUMINARY_ALLOWED_HOSTS).
        </p>
      )}
    </div>
  )
}

// What a phone still needs, from what Tailscale on this computer reports. Unknown (null)
// means the CLI could not be asked, e.g. Tailscale in another container: the plain steps.
function Readiness({
  data,
  onCheck,
  checking,
}: {
  data: RemoteAccess
  onCheck: () => void
  checking: boolean
}) {
  const serve = data.port != null && (
    <code className="select-all font-mono text-ink-1">{serveCommand(data.port, data.serve_ports)}</code>
  )
  if (data.https_ready == null) {
    return (
      <p className="text-caption text-ink-2">
        {data.tailscale_name == null && "Tailscale isn't running on this computer, or can't be asked. "}
        Needs Tailscale on this computer and the phone, with HTTPS turned on for your tailnet.
        {serve && <> Run {serve} here once.</>}
      </p>
    )
  }
  const steps: React.ReactNode[] = []
  if (!data.https_ready) {
    steps.push(
      <>
        Turn on HTTPS Certificates for your tailnet at{" "}
        <a className="underline" href={TAILSCALE_DNS} target="_blank" rel="noreferrer">
          the Tailscale admin console
        </a>
        .
      </>,
    )
  }
  if (serve && !data.serving) steps.push(<>Run {serve} on this computer once.</>)
  if (steps.length === 0) {
    return <p className="text-caption text-ink-2">Tailscale is ready: HTTPS is on and it forwards to this app.</p>
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-caption text-ink-2">Before a phone can pair:</p>
      <ol className="list-decimal pl-5 text-caption text-ink-2">
        {steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      <div>
        <Button variant="ghost" onClick={onCheck} disabled={checking}>
          {checking ? "Checking…" : "Check again"}
        </Button>
      </div>
    </div>
  )
}
