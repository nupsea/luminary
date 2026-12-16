import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiError, detailFromError } from "@/lib/apiClient"
import type { PairingInvite } from "@/lib/pairingQr"

import { forgetPairing, loadPairing, savePairing, scanInvite } from "./native"
import { type Pairing, checkServer, pairWith, parseServer, serveFrom } from "./server"

type State =
  | { kind: "loading" }
  | { kind: "unpaired"; error?: string }
  | { kind: "pairing" }
  | { kind: "paired"; pairing: Pairing; version?: string; problem?: string }

const REVOKED = "This phone's pairing was revoked. Forget it, then pair again."

function problemOf(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return REVOKED
  return detailFromError(err, "The server did not answer. Is Tailscale on?").message
}

async function open(pairing: Pairing, setState: (state: State) => void) {
  serveFrom(pairing)
  setState({ kind: "paired", pairing })
  try {
    const health = await checkServer()
    setState({ kind: "paired", pairing, version: health.version })
  } catch (err) {
    setState({ kind: "paired", pairing, problem: problemOf(err) })
  }
}

/**
 * The mobile shell (#448, #449): pairs this phone with a Luminary server (#535) by the QR code
 * Settings > Devices shows, or by its address and code typed in. Reading arrives with #454.
 */
export function MobileApp() {
  const [state, setState] = useState<State>({ kind: "loading" })

  useEffect(() => {
    let live = true
    loadPairing()
      .then((pairing) => {
        if (!live) return
        if (pairing) void open(pairing, setState)
        else setState({ kind: "unpaired" })
      })
      .catch((err: unknown) => {
        if (live) setState({ kind: "unpaired", error: `The keychain could not be read: ${String(err)}` })
      })
    return () => {
      live = false
    }
  }, [])

  async function pair(invite: PairingInvite, name: string) {
    const server = parseServer(invite.server)
    if ("error" in server) {
      setState({ kind: "unpaired", error: server.error })
      return
    }
    setState({ kind: "pairing" })
    try {
      const pairing = await pairWith(server, invite.code, name)
      await savePairing(pairing)
      await open(pairing, setState)
    } catch (err) {
      setState({ kind: "unpaired", error: detailFromError(err, "Pairing failed.").message })
    }
  }

  async function forget() {
    await forgetPairing()
    setState({ kind: "unpaired" })
  }

  return (
    <main className="lum-safe-area mx-auto flex min-h-screen max-w-md flex-col gap-4 px-6">
      <h1 className="text-xl font-semibold">Luminary</h1>
      {state.kind === "loading" && <p className="text-sm text-muted-foreground">Opening...</p>}
      {(state.kind === "unpaired" || state.kind === "pairing") && (
        <PairForm
          busy={state.kind === "pairing"}
          error={state.kind === "unpaired" ? state.error : undefined}
          onPair={(invite, name) => void pair(invite, name)}
          onError={(error) => setState({ kind: "unpaired", error })}
        />
      )}
      {state.kind === "paired" && <Paired state={state} onForget={forget} />}
    </main>
  )
}

function PairForm({
  busy,
  error,
  onPair,
  onError,
}: {
  busy: boolean
  error?: string
  onPair: (invite: PairingInvite, name: string) => void
  onError: (error: string) => void
}) {
  const [server, setServer] = useState("")
  const [code, setCode] = useState("")
  const [name, setName] = useState("Phone")

  async function scanCode() {
    try {
      const invite = await scanInvite()
      if ("error" in invite) onError(invite.error)
      else onPair(invite, name)
    } catch (err) {
      onError(`The camera could not scan: ${String(err)}`)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        On your computer, open Settings &gt; Devices and choose Pair a device. Then scan the QR
        code it shows.
      </p>
      <label className="flex flex-col gap-1 text-sm">
        This phone's name
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </label>
      <Button variant="primary" size="md" disabled={busy || !name.trim()} onClick={() => void scanCode()}>
        Scan the code
      </Button>
      {/* The labels match the computer's, so each value goes in the field of its name. */}
      <p className="pt-2 text-sm text-muted-foreground">
        Or type what your computer shows beside the QR code:
      </p>
      <label className="flex flex-col gap-1 text-sm">
        Server address
        <Input
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          placeholder="https://…ts.net"
          value={server}
          onChange={(e) => setServer(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Pairing code
        <Input
          className="font-mono"
          autoCapitalize="characters"
          autoCorrect="off"
          value={code}
          maxLength={32}
          onChange={(e) => setCode(e.target.value)}
        />
      </label>
      <Button
        size="md"
        disabled={busy || !server.trim() || !code.trim() || !name.trim()}
        onClick={() => onPair({ server, code }, name)}
      >
        {busy ? "Pairing..." : "Pair"}
      </Button>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  )
}

function Paired({
  state,
  onForget,
}: {
  state: Extract<State, { kind: "paired" }>
  onForget: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string>()
  const host = new URL(state.pairing.server).host

  async function forget() {
    try {
      await onForget()
    } catch (err) {
      setError(`The keychain entry could not be removed: ${String(err)}`)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm">
        Paired with <span className="font-mono">{host}</span>
      </p>
      {state.version && <p className="text-sm text-muted-foreground">Luminary {state.version} answers.</p>}
      {!state.version && !state.problem && <p className="text-sm text-muted-foreground">Checking...</p>}
      {state.problem && <p className="text-sm text-destructive">{state.problem}</p>}
      {!confirming ? (
        <Button size="md" onClick={() => setConfirming(true)}>
          Forget this server
        </Button>
      ) : (
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <p className="text-sm">
            This phone forgets its token. Your computer still lists it until you revoke it in
            Settings &gt; Devices.
          </p>
          <div className="flex gap-2">
            <Button variant="danger" size="md" onClick={() => void forget()}>
              Forget
            </Button>
            <Button size="md" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </div>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  )
}
