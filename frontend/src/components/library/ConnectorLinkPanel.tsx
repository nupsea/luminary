import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { type Connector, type ConnectorPreview, type Picks, togglePick } from "@/lib/connectorsApi"

const LINK_ACTION = "h-6 gap-1 px-2 text-caption font-medium text-ink-1 [&_svg]:size-3"

interface ConnectorLinkPanelProps {
  connector: Connector
  preview: ConnectorPreview | null
  picks: Picks
  previewing: boolean
  previewError: string | null
  inputs: Record<string, string>
  onInputs: (inputs: Record<string, string>) => void
  onConnect: () => void
  onPreview: () => void
  onPicks: (picks: Picks) => void
}

/** What the upload dialog shows under a link an installed connector claims: whether it is
 *  signed in, and the choices its preview offers before the fetch. */
export function ConnectorLinkPanel({
  connector,
  preview,
  picks,
  previewing,
  previewError,
  inputs,
  onInputs,
  onConnect,
  onPreview,
  onPicks,
}: ConnectorLinkPanelProps) {
  const needsSignIn = connector.credentials.length > 0 && !connector.connected
  return (
    <div className="mt-2 space-y-2">
      {needsSignIn ? (
        <Notice
          role="status"
          className="px-2.5 py-1.5 text-caption"
          action={<Button variant="ghost" onClick={onConnect} className={LINK_ACTION}>Connect</Button>}
        >
          {connector.label} link: sign in first
        </Notice>
      ) : (
        <Notice
          tone="info"
          className="px-2.5 py-1.5 text-caption"
          action={
            connector.preview && !preview ? (
              <Button variant="ghost" onClick={onPreview} disabled={previewing} className={LINK_ACTION}>
                {previewing && <Loader2 aria-hidden className="animate-spin" />}
                {previewing ? "Reading..." : "Choose what to import"}
              </Button>
            ) : undefined
          }
        >
          {connector.label} link
        </Notice>
      )}
      {connector.inputs.map((field) => (
        <div key={field.name} className="text-caption">
          <label htmlFor={`input-${field.name}`} className="mb-1 block font-medium text-ink-1">
            {field.label}
            {!(field.required ?? true) && <span className="ml-1 font-normal text-ink-2">(optional)</span>}
          </label>
          <input
            id={`input-${field.name}`}
            type={field.secret ? "password" : "text"}
            value={inputs[field.name] ?? ""}
            onChange={(e) => onInputs({ ...inputs, [field.name]: e.target.value })}
            className="w-full rounded-md border border-hairline bg-raised px-2.5 py-1.5 text-caption text-ink-1 focus:outline-none focus:ring-2 focus:ring-focus"
          />
          {field.help && <p className="mt-0.5 text-ink-2">{field.help}</p>}
        </div>
      ))}
      {previewError && <p role="alert" className="text-caption text-negative-fg">{previewError}</p>}
      {preview && <PreviewChoices preview={preview} picks={picks} onPicks={onPicks} />}
    </div>
  )
}

function PreviewChoices({
  preview,
  picks,
  onPicks,
}: {
  preview: ConnectorPreview
  picks: Picks
  onPicks: (picks: Picks) => void
}) {
  return (
    <div className="space-y-2 rounded-md border border-hairline bg-sunken px-2.5 py-2 text-caption">
      <div>
        <p className="font-medium text-ink-1">{preview.title}</p>
        {preview.detail && <p className="text-ink-2">{preview.detail}</p>}
      </div>
      {preview.choices.map((choice) => (
        <fieldset key={choice.field} className="space-y-1">
          <legend className="font-medium text-ink-1">{choice.label}</legend>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {choice.options.map((option) => (
              <label key={option.value} className="flex cursor-pointer items-start gap-2 select-none">
                <input
                  type={choice.multiple ? "checkbox" : "radio"}
                  name={choice.field}
                  checked={(picks[choice.field] ?? []).includes(option.value)}
                  onChange={() => onPicks(togglePick(picks, choice, option.value))}
                  className="mt-0.5 h-3.5 w-3.5"
                />
                <span className="text-ink-1">
                  {option.label}
                  {option.detail && <span className="ml-1 text-ink-2">{option.detail}</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  )
}
