// This computer's Tailscale name, which turns on reaching it from a phone (#535). Off until set.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPut, detailFromError } from "@/lib/apiClient"
import type { components } from "@/types/api"

type RemoteAccess = components["schemas"]["RemoteAccessResponse"]

const REMOTE_KEY = ["devices", "remote"]

export function PhoneAccess() {
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useQuery({
    queryKey: REMOTE_KEY,
    queryFn: () => apiGet<RemoteAccess>("/devices/remote"),
  })
  const [draft, setDraft] = useState("")
  const save = useMutation({
    mutationFn: (host: string) => apiPut<RemoteAccess>("/devices/remote", { host }),
    onSuccess: (next) => {
      queryClient.setQueryData(REMOTE_KEY, next)
      setDraft("")
    },
  })

  if (isLoading) return <Skeleton className="h-16 w-full" />
  if (isError || !data) return <Notice tone="negative">Couldn't load phone access.</Notice>

  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui font-medium text-ink-1">Reach from your phone</p>
      {data.host ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-caption text-ink-2">
            Phones on your tailnet reach <span className="font-mono text-ink-1">{data.server}</span>
          </p>
          <Button variant="ghost" onClick={() => save.mutate("")} disabled={save.isPending}>
            Turn off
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
      {save.isError && (
        <Notice tone="negative">{detailFromError(save.error, "Could not save the address").message}</Notice>
      )}
      {data.port != null && (
        <p className="text-caption text-ink-2">
          Needs Tailscale on this computer and the phone, with HTTPS turned on for your tailnet. Run{" "}
          <code className="font-mono text-ink-1">tailscale serve --bg {data.port}</code> here once.
        </p>
      )}
      {!data.host && data.from_environment.length > 0 && (
        <p className="text-caption text-ink-2">
          Also answering to {data.from_environment.join(", ")} (LUMINARY_ALLOWED_HOSTS).
        </p>
      )}
    </div>
  )
}
