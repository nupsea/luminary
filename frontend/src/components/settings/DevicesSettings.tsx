// Pairing and revoking devices: the only way a caller other than this app reaches the backend.
// A code is shown here and sent by the other caller, which gets a token; revoking cuts it off.
// A phone scans it as a QR code with the server's Tailscale address (#535).

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiDelete, apiGet, apiPost, detailFromError } from "@/lib/apiClient"
import { splitDevices } from "@/lib/deviceList"
import { unreachableReason } from "@/lib/pairingReach"
import type { components } from "@/types/api"

import { PairingQr } from "./PairingQr"
import { PhoneAccess } from "./PhoneAccess"

type Device = components["schemas"]["DeviceResponse"]
type PairingCode = components["schemas"]["PairingCodeResponse"]

const DEVICES_KEY = ["devices"]

function formatWhen(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : "never"
}

// Pairing happens on the other device, so nothing here learns of it; poll while a code is live.
const POLL_WHILE_PAIRING_MS = 3000

export function DevicesSettings() {
  const queryClient = useQueryClient()
  const [code, setCode] = useState<PairingCode | null>(null)
  const { data, isLoading, isError } = useQuery({
    queryKey: DEVICES_KEY,
    queryFn: () => apiGet<Device[]>("/devices"),
    refetchInterval: () =>
      code && Date.now() < new Date(code.expires_at).getTime() ? POLL_WHILE_PAIRING_MS : false,
  })
  const [confirming, setConfirming] = useState<string | null>(null)
  const [showOlder, setShowOlder] = useState(false)
  const split = data ? splitDevices(data) : null
  const unreachable = code ? unreachableReason(code) : null
  // No QR code and no address for a phone when the address leads to another app.
  const server = code && !unreachable ? code.server : null

  const issue = useMutation({
    mutationFn: () => apiPost<PairingCode>("/devices/pairing-code"),
    onSuccess: setCode,
    onError: (err) => toast.error(detailFromError(err, "Could not create a pairing code").message),
  })
  const revoke = useMutation({
    mutationFn: (id: string) => apiDelete(`/devices/${id}`),
    onSuccess: () => {
      setConfirming(null)
      void queryClient.invalidateQueries({ queryKey: DEVICES_KEY })
    },
    onError: (err) => toast.error(detailFromError(err, "Could not revoke the device").message),
  })

  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-ink-2">
        A phone, a script or a browser extension needs a pairing code from here before it can
        reach your library.
      </p>

      <PhoneAccess />

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => issue.mutate()} disabled={issue.isPending}>
          {code ? "Show a new code" : "Pair a device"}
        </Button>
        {code && (
          <div className="flex flex-wrap items-center gap-4">
            {server && <PairingQr invite={{ server, code: code.code }} />}
            {/* The labels are the phone app's field names, so what to type where is plain. */}
            <div className="flex flex-col gap-2">
              {server && (
                <p className="text-caption text-ink-2">
                  On the phone, tap Scan the code and point it here, or type these two.
                </p>
              )}
              {server && (
                <div>
                  <p className="text-caption text-ink-2">Server address</p>
                  <p className="select-all font-mono text-ui text-ink-1">{server}</p>
                </div>
              )}
              <div>
                <p className="text-caption text-ink-2">Pairing code</p>
                <p className="select-all font-mono text-h3 font-semibold tracking-widest text-ink-1">{code.code}</p>
              </div>
              <p className="text-caption text-ink-2">
                Use it before {new Date(code.expires_at).toLocaleTimeString()}. It works once.
              </p>
              {unreachable && <Notice tone="caution">No QR code for a phone: {unreachable}</Notice>}
              {!code.server && (
                <Notice tone="caution">
                  No QR code for a phone yet: turn on Reach from your phone above, then Show a new code.
                </Notice>
              )}
            </div>
          </div>
        )}
      </div>

      {isLoading && <Skeleton className="h-12 w-full" />}
      {isError && <Notice tone="negative">Couldn't load paired devices.</Notice>}
      {data && data.length === 0 && <p className="text-caption text-ink-2">No devices paired yet.</p>}
      {split && data && data.length > 0 && (
        <ul className="divide-y divide-hairline rounded-md border border-hairline">
          {[
            ...split.active,
            ...split.recentRevoked,
            ...(showOlder ? split.olderRevoked : []),
          ].map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-ui font-medium text-ink-1">{device.name}</p>
                <p className="text-caption text-ink-2">
                  {device.revoked_at
                    ? `Revoked ${formatWhen(device.revoked_at)}`
                    : `Paired ${formatWhen(device.created_at)} · last seen ${formatWhen(device.last_seen_at)}`}
                </p>
              </div>
              {!device.revoked_at &&
                (confirming === device.id ? (
                  <div className="flex shrink-0 gap-2">
                    <Button variant="danger" onClick={() => revoke.mutate(device.id)} disabled={revoke.isPending}>
                      Revoke
                    </Button>
                    <Button onClick={() => setConfirming(null)}>Keep</Button>
                  </div>
                ) : (
                  <Button onClick={() => setConfirming(device.id)}>Revoke…</Button>
                ))}
            </li>
          ))}
          {split.olderRevoked.length > 0 && (
            <li className="px-1 py-1">
              <Button variant="ghost" onClick={() => setShowOlder((v) => !v)}>
                {showOlder ? "Hide older revoked devices" : `Show ${split.olderRevoked.length} older revoked`}
              </Button>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
