import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, Download, ExternalLink, Loader2, Plug } from "lucide-react"
import { toast } from "sonner"
import { ConnectorConnectModal } from "@/components/library/ConnectorConnectModal"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import {
  CATALOGUE_KEY,
  CONNECTORS_KEY,
  type CatalogueItem,
  type Connector,
  connectorStatus,
  disconnectConnector,
  installFromCatalogue,
  listCatalogue,
  listConnectors,
  offeredFromCatalogue,
  uninstallConnector,
} from "@/lib/connectorsApi"
import { formatBytes } from "@/lib/setupApi"

/** The installed connectors, one card each drawn from what the connector described, then the
 *  catalogue's, each showing its licence and its source's terms before an install. */
export function ConnectorSettings() {
  const { data, isLoading, isError } = useQuery({ queryKey: CONNECTORS_KEY, queryFn: listConnectors })
  const [connecting, setConnecting] = useState<Connector | null>(null)
  const queryClient = useQueryClient()

  if (isLoading) return <Skeleton className="h-16 w-full" />
  if (isError) return <Notice tone="negative">Could not list the installed connectors.</Notice>
  return (
    <div className="flex flex-col gap-3">
      {(data ?? []).length === 0 && (
        <p className="text-caption text-ink-2">
          No connectors installed. A connector brings in links from one source, such as YouTube.
        </p>
      )}
      {(data ?? []).map((c) => (
        <ConnectorCard key={c.name} connector={c} onConnect={() => setConnecting(c)} />
      ))}
      <CatalogueSection />
      <ConnectorConnectModal
        connector={connecting}
        onClose={() => setConnecting(null)}
        onSuccess={() => void queryClient.invalidateQueries({ queryKey: CONNECTORS_KEY })}
      />
    </div>
  )
}

type PendingAction = "uninstall" | "disconnect"

const CONFIRM_TEXT: Record<PendingAction, (label: string) => string> = {
  uninstall: (label) => `Uninstall ${label}? Its documents stay in your library.`,
  disconnect: (label) => `Disconnect ${label}? Its stored sign-in is removed.`,
}

function ConnectorCard({ connector, onConnect }: { connector: Connector; onConnect: () => void }) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  // Both actions remove something: each waits for a second, explicit click.
  const [pending, setPending] = useState<PendingAction | null>(null)
  const signsIn = connector.credentials.length > 0
  // The check is a request to the source, so it runs only for a stored sign-in.
  const { data: status, isLoading, isError } = useQuery({
    queryKey: [...CONNECTORS_KEY, connector.name, "status"],
    queryFn: () => connectorStatus(connector.name),
    enabled: signsIn && connector.connected,
  })

  async function run(action: PendingAction) {
    setBusy(true)
    try {
      if (action === "uninstall") {
        await uninstallConnector(connector.name)
        toast.success(`${connector.label} uninstalled. Its documents stay in your library.`)
      } else {
        await disconnectConnector(connector.name)
        toast.success(`${connector.label} disconnected`)
      }
      await queryClient.invalidateQueries({ queryKey: CONNECTORS_KEY })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Could not ${action} ${connector.label}`)
    } finally {
      setBusy(false)
      setPending(null)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-hairline bg-raised p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-hairline bg-sunken">
            <Plug aria-hidden className="size-4 text-ink-2" />
          </span>
          <div className="min-w-0">
            <h4 className="text-ui font-medium text-ink-1">{connector.label}</h4>
            <p className="truncate text-caption text-ink-2">
              {connector.version} · {connector.licence} ·{" "}
              <a href={connector.terms.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 hover:underline">
                source terms <ExternalLink aria-hidden className="size-2.5" />
              </a>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {signsIn && (
            <Button onClick={onConnect}>{connector.connected ? "Update sign-in" : "Connect"}</Button>
          )}
          {signsIn && connector.connected && (
            <Button variant="ghost" onClick={() => setPending("disconnect")} disabled={busy}>
              Disconnect
            </Button>
          )}
          <Button variant="ghost" onClick={() => setPending("uninstall")} disabled={busy}>
            Uninstall
          </Button>
        </div>
      </div>
      {pending && (
        <Notice
          tone="negative"
          className="flex-col items-stretch sm:flex-row sm:items-center"
          action={
            <div className="flex gap-2">
              <Button onClick={() => setPending(null)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void run(pending)} disabled={busy}>
                {busy && <Loader2 aria-hidden className="animate-spin" />}
                {pending === "uninstall" ? "Uninstall" : "Disconnect"}
              </Button>
            </div>
          }
        >
          {CONFIRM_TEXT[pending](connector.label)}
        </Notice>
      )}
      <ConnectorStatusLine
        connector={connector}
        signsIn={signsIn}
        checking={isLoading}
        failed={isError}
        status={status}
      />
    </div>
  )
}

function ConnectorStatusLine({
  connector,
  signsIn,
  checking,
  failed,
  status,
}: {
  connector: Connector
  signsIn: boolean
  checking: boolean
  failed: boolean
  status: Awaited<ReturnType<typeof connectorStatus>> | undefined
}) {
  if (!signsIn) return <p className="text-caption text-ink-2">Ready. Paste one of its links in Add document.</p>
  if (!connector.connected) return <p className="text-caption text-ink-2">Not connected.</p>
  if (checking) return <p className="text-caption text-ink-2">Checking the sign-in...</p>
  if (failed) return <p className="text-caption text-caution-fg">Could not check the sign-in with {connector.label}.</p>
  if (status && !status.valid) {
    return <p className="text-caption text-caution-fg">Sign-in not accepted: {status.error ?? "connect again"}</p>
  }
  return (
    <p className="flex items-center gap-1.5 text-caption text-positive-fg">
      <CheckCircle2 aria-hidden className="size-3.5" />
      Connected{status?.account ? ` as ${status.account}` : ""}
    </p>
  )
}

function CatalogueSection() {
  const { data, isLoading, isError } = useQuery({ queryKey: CATALOGUE_KEY, queryFn: listCatalogue })
  if (isLoading) return <Skeleton className="h-12 w-full" />
  if (isError) return <Notice tone="negative">Could not read the connector catalogue.</Notice>
  const offered = offeredFromCatalogue(data ?? [])
  if (offered.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      <h4 className="lum-eyebrow">Available</h4>
      {offered.map((item) => (
        <CatalogueCard key={item.name} item={item} />
      ))}
    </div>
  )
}

function CatalogueCard({ item }: { item: CatalogueItem }) {
  const queryClient = useQueryClient()
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleInstall() {
    setError(null)
    setProgress("Starting...")
    try {
      await installFromCatalogue(item.name, (event) => setProgress(event.detail ?? "Installing..."))
      await queryClient.invalidateQueries({ queryKey: CONNECTORS_KEY })
      toast.success(`${item.label} installed`)
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not install ${item.label}`)
    } finally {
      setProgress(null)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed border-hairline p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-ui font-medium text-ink-1">
            {item.label} <span className="font-normal text-ink-2">{item.version}</span>
          </h4>
          <p className="text-caption text-ink-2">{item.summary}</p>
          <p className="text-caption text-ink-2">
            {item.licence} · {formatBytes(item.size_bytes)} ·{" "}
            <a href={item.repository} target="_blank" rel="noreferrer" className="hover:underline">
              source code
            </a>
            {item.installed_version && ` · installed ${item.installed_version}`}
          </p>
        </div>
        <Button variant="primary" onClick={() => void handleInstall()} disabled={progress !== null}>
          {progress !== null ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
          {item.installed_version ? "Update" : "Install"}
        </Button>
      </div>
      <div className="flex flex-col gap-1 rounded-md bg-sunken p-2 text-caption text-ink-2">
        <p className="font-medium text-ink-1">The source's terms</p>
        <p>{item.terms.statement}</p>
        <a href={item.terms.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:underline">
          Read them in full <ExternalLink aria-hidden className="size-3" />
        </a>
      </div>
      {progress && <p className="text-caption text-ink-2">{progress}</p>}
      {error && <Notice tone="negative">{error}</Notice>}
    </div>
  )
}
