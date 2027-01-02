import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"

import type { HeldDocument } from "./cache"
import type { KeepChoices } from "./keep"

const CHECKBOX = "size-4 shrink-0 accent-action"

interface Storage {
  used: number | null
  /** Whether the phone keeps this store when space runs short; null where it cannot say. */
  persisted: boolean | null
}

function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`
}

/** What the webview says of its storage, read again whenever *revision* changes. */
function useStorage(revision: unknown): Storage {
  const [storage, setStorage] = useState<Storage>({ used: null, persisted: null })
  useEffect(() => {
    const api = typeof navigator === "undefined" ? undefined : navigator.storage
    if (!api) return
    let live = true
    void Promise.all([
      typeof api.estimate === "function" ? api.estimate().catch(() => null) : null,
      typeof api.persisted === "function" ? api.persisted().catch(() => null) : null,
    ]).then(([estimate, persisted]) => {
      if (live) setStorage({ used: estimate?.usage ?? null, persisted })
    })
    return () => {
      live = false
    }
  }, [revision])
  return storage
}

/**
 * What the phone keeps without being opened, how much space that takes, and the copies it holds
 * of another library, to free.
 */
export function OnThisPhone({
  keep,
  onKeep,
  saved,
  held,
  onDropHeld,
}: {
  keep: KeepChoices
  onKeep: (next: KeepChoices) => void
  saved: number
  held: HeldDocument[]
  onDropHeld: () => Promise<void>
}) {
  const storage = useStorage(`${saved}:${held.length}`)
  const [confirming, setConfirming] = useState(false)

  return (
    <div className="flex flex-col gap-2">
      <p className="text-ui text-ink-1">Keep on this phone</p>
      <label className="flex items-center gap-2 text-ui text-ink-1">
        <input
          type="checkbox"
          className={CHECKBOX}
          checked={keep.favorites}
          onChange={(e) => onKeep({ ...keep, favorites: e.target.checked })}
        />
        Favorites
      </label>
      <label className="flex items-center gap-2 text-ui text-ink-1">
        <input
          type="checkbox"
          className={CHECKBOX}
          checked={keep.recent}
          onChange={(e) => onKeep({ ...keep, recent: e.target.checked })}
        />
        Recently opened
      </label>
      <p>
        {saved === 1 ? "1 document" : `${saved} documents`} on this phone
        {storage.used !== null && `, ${megabytes(storage.used)} in all`}
        {storage.persisted === false && ". The phone may remove them if it runs short of space"}
        {storage.persisted === true && ", kept when space runs short"}.
      </p>
      {held.length > 0 && (
        <div className="flex flex-col gap-2">
          <p>
            {held.length === 1 ? "1 document" : `${held.length} documents`} from another space or server stay here,
            and read again once you pair with it.
          </p>
          {!confirming ? (
            <Button size="sm" className="self-start" onClick={() => setConfirming(true)}>
              Delete them
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={() => void onDropHeld().finally(() => setConfirming(false))}
              >
                Delete {held.length === 1 ? "it" : `all ${held.length}`}
              </Button>
              <Button size="sm" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
