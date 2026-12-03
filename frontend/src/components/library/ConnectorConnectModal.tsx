import { useState } from "react"
import { Check, ExternalLink, KeyRound, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { type Connector, connectConnector, fieldValues } from "@/lib/connectorsApi"
import { cn } from "@/lib/utils"

interface ConnectorConnectModalProps {
  connector: Connector | null
  onClose: () => void
  onSuccess?: () => void
}

const FIELD = "w-full rounded-md border border-hairline bg-sunken px-3 py-2 text-ink-1 focus:outline-none focus:ring-2 focus:ring-focus"

/** One sign-in form for every connector, drawn from the fields its `describe` declares. */
export function ConnectorConnectModal({ connector, onClose, onSuccess }: ConnectorConnectModalProps) {
  const [form, setForm] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!connector) return null
  const fields = connector.credentials

  function close() {
    setForm({})
    setError(null)
    onClose()
  }

  async function handleSave() {
    if (!connector) return
    const { values, missing } = fieldValues(fields, form)
    if (missing.length > 0) {
      setError(`Fill in ${missing.join(", ")}`)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const status = await connectConnector(connector.name, values)
      toast.success(status.account ? `Connected to ${connector.label} as ${status.account}` : `${connector.label} connected`)
      setForm({})
      onClose()
      onSuccess?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not connect ${connector.label}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader className="flex-row items-center gap-2.5 space-y-0 border-b border-hairline pb-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-hairline bg-sunken">
            <KeyRound aria-hidden className="size-4 text-ink-2" />
          </span>
          <div className="text-left">
            <DialogTitle className="text-title">Connect {connector.label}</DialogTitle>
            <DialogDescription className="text-caption">Stored on this machine, readable only by you</DialogDescription>
          </div>
        </DialogHeader>

        <div className="space-y-3.5">
          {fields.map((field) => (
            <div key={field.name}>
              <label htmlFor={`cred-${field.name}`} className="mb-1.5 block text-caption font-medium text-ink-1">
                {field.label}
                {!(field.required ?? true) && <span className="ml-1 font-normal text-ink-2">(optional)</span>}
              </label>
              {field.multiline ? (
                <textarea
                  id={`cred-${field.name}`}
                  rows={4}
                  value={form[field.name] ?? ""}
                  onChange={(e) => {
                    setForm({ ...form, [field.name]: e.target.value })
                    setError(null)
                  }}
                  spellCheck={false}
                  autoComplete="off"
                  className={cn(FIELD, "resize-none font-mono text-caption")}
                />
              ) : (
                <input
                  id={`cred-${field.name}`}
                  type={field.secret ? "password" : "text"}
                  value={form[field.name] ?? ""}
                  onChange={(e) => {
                    setForm({ ...form, [field.name]: e.target.value })
                    setError(null)
                  }}
                  autoComplete="off"
                  className={cn(FIELD, "text-body")}
                />
              )}
              {field.help && <p className="mt-1 text-caption text-ink-2">{field.help}</p>}
            </div>
          ))}
          {error && <p role="alert" className="text-caption text-negative-fg">{error}</p>}
          <a
            href={connector.terms.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-caption text-ink-2 hover:underline"
          >
            {connector.label}'s terms <ExternalLink aria-hidden className="size-3" />
          </a>
        </div>

        <DialogFooter className="border-t border-hairline pt-4">
          <Button variant="ghost" onClick={close} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} disabled={saving} className="gap-1.5">
            {saving ? <Loader2 aria-hidden className="animate-spin" /> : <Check aria-hidden />}
            {saving ? "Checking..." : "Check and connect"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
