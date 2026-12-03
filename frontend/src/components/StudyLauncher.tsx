// StudyLauncher -- one sheet every study entry point opens (docs/study-launcher.md).
// Reads launcherStore; mounted once in App.tsx. Opened via the luminary:launch-study
// event. Honest preview + mode-aware teach-back; Start records a Study Event and
// routes to Study.

import { useEffect } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"
import { useLauncherStore, type StudyMode } from "@/store/launcherStore"
import { LAUNCH_STUDY_EVENT, type StudyScope } from "@/lib/studyLauncher"

const MODES: { value: StudyMode; label: string }[] = [
  { value: "quick_quiz", label: "Quick quiz" },
  { value: "full_session", label: "Full session" },
  { value: "drill", label: "Drill" },
]
const LENGTHS = [5, 15, 25].map((n) => ({ value: String(n), label: `${n} min` }))

export function StudyLauncher() {
  const {
    open, scope, mode, lengthMin, loading, starting, error, preview, teachbackAvailable,
    openWith, close, setMode, setLength, start,
  } = useLauncherStore()

  // open via the cross-surface event bus (I-11)
  useEffect(() => {
    function onLaunch(e: Event) {
      const detail = (e as CustomEvent<{ scope: StudyScope }>).detail
      if (detail?.scope) openWith(detail.scope)
    }
    window.addEventListener(LAUNCH_STUDY_EVENT, onLaunch)
    return () => window.removeEventListener(LAUNCH_STUDY_EVENT, onLaunch)
  }, [openWith])

  async function onStart() {
    const res = await start()
    if (res) {
      window.dispatchEvent(new CustomEvent("luminary:navigate", { detail: { tab: "study" } }))
    }
  }

  const scopeLabel = scope?.label ?? scope?.ref ?? (scope?.type === "daily" ? "Today's pick" : scope?.type)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Study</DialogTitle>
          <DialogDescription>
            Scope · <span className="text-foreground">{scopeLabel}</span>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Mode</div>
            <SegmentedControl label="Mode" value={mode} options={MODES} onChange={setMode} />
            {teachbackAvailable && (
              <div className="text-xs text-muted-foreground">Teach-back available at the end.</div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">Length</div>
            <SegmentedControl
              label="Length"
              value={String(lengthMin)}
              options={LENGTHS}
              onChange={(v) => setLength(Number(v))}
            />
          </div>

          <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
            {loading ? (
              <Skeleton className="h-4 w-3/4" />
            ) : error ? (
              <span className="text-caution-fg">{error}</span>
            ) : preview ? (
              <PreviewLine />
            ) : (
              <span className="text-muted-foreground">Pick something to study.</span>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="primary" size="md" onClick={onStart} disabled={starting}>
            {starting ? "Starting…" : "Start →"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PreviewLine() {
  const preview = useLauncherStore((s) => s.preview)
  if (!preview) return null
  const { due_count, generated_count, unmapped_count, topic_mix, thin_scope_warning } = preview
  const total = due_count + generated_count
  return (
    <div className="space-y-1">
      <div>
        {total === 0 ? (
          <span className="text-muted-foreground">No due cards in this scope yet.</span>
        ) : (
          <>
            <span className="text-foreground">{due_count} due</span>
            {generated_count > 0 && <> + {generated_count} generated</>}
            {topic_mix.length > 0 && (
              <span className="text-muted-foreground"> · {topic_mix.slice(0, 3).join(", ")}</span>
            )}
          </>
        )}
      </div>
      {unmapped_count > 0 && (
        <div className="text-xs text-muted-foreground">{unmapped_count} not yet mapped to a concept</div>
      )}
      {thin_scope_warning && (
        <div className="text-xs text-caution-fg">{thin_scope_warning}</div>
      )}
    </div>
  )
}
