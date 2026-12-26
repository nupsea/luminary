import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { detailFromError } from "@/lib/apiClient"
import type { PairingInvite } from "@/lib/pairingQr"

import { cancelScan, forgetPairing, loadPairing, savePairing, scanInvite } from "./native"
import { Library } from "./Reading"
import { ScanView } from "./ScanView"
import { type Pairing, pairWith, parseServer, serveFrom } from "./server"
import { isUnreachable } from "./sync"

type State =
  | { kind: "loading" }
  | { kind: "unpaired"; error?: string }
  | { kind: "pairing" }
  | { kind: "paired"; pairing: Pairing }

/**
 * The mobile shell (#448, #449): pairs this phone with a Luminary server (#535) by the QR code
 * Settings > Devices shows, or by its address and code typed in, then reads its library (#454).
 */
export function MobileApp() {
  const [state, setState] = useState<State>({ kind: "loading" })

  useEffect(() => {
    let live = true
    loadPairing()
      .then((pairing) => {
        if (!live) return
        if (pairing) {
          serveFrom(pairing)
          setState({ kind: "paired", pairing })
        } else setState({ kind: "unpaired" })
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
      serveFrom(pairing)
      setState({ kind: "paired", pairing })
    } catch (err) {
      // A request that got no answer: the phone shows only "Load failed" or "Failed to fetch".
      const error = isUnreachable(err)
        ? `Could not reach ${server.origin}. Check that Tailscale is on and connected on this phone, ` +
          "and that the computer showing the code runs tailscale serve."
        : detailFromError(err, "Pairing failed.").message
      setState({ kind: "unpaired", error })
    }
  }

  async function forget() {
    await forgetPairing()
    setState({ kind: "unpaired" })
  }

  return (
    <main className="lum-phone lum-safe-area mx-auto flex min-h-screen max-w-md flex-col gap-4 px-6">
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
      {state.kind === "paired" && <Library pairing={state.pairing} onForget={forget} />}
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
  const [scanning, setScanning] = useState(false)

  async function scanCode() {
    setScanning(true)
    try {
      const invite = await scanInvite()
      if (invite && "error" in invite) onError(invite.error)
      else if (invite) onPair(invite, name)
    } catch (err) {
      onError(`The camera could not scan: ${String(err)}`)
    } finally {
      setScanning(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      {scanning && <ScanView onCancel={() => void cancelScan()} />}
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
