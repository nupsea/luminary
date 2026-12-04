import { useState } from "react"
import { Loader2, Mic, Square } from "lucide-react"
import { DictationModelChoice } from "@/components/setup/DictationModelChoice"
import { InstallComponentButton } from "@/components/setup/InstallComponentButton"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useAudioRecorder } from "@/hooks/useAudioRecorder"
import { useCapability, useComponents } from "@/hooks/useSetup"
import { cn } from "@/lib/utils"

export interface VoiceRecordButtonProps {
  onTranscribed: (text: string) => void
  label?: string
  recordingLabel?: string
  className?: string
  size?: "sm" | "default"
  title?: string
  variant?: "default" | "pill" | "icon"
}

export function VoiceRecordButton({
  onTranscribed,
  label,
  recordingLabel = "Listening...",
  className,
  size = "default",
  title = "Dictate with voice (Whisper)",
  variant = "default",
}: VoiceRecordButtonProps) {
  const { isRecording, isTranscribing, toggleRecording } = useAudioRecorder({
    onTranscribed,
  })
  // The installer ships no transcriber -- faster-whisper pulls GPL code, so it
  // is a component the user adds afterwards. Until then the mic offers the
  // install rather than recording: hidden, nobody learned dictation existed.
  const dictation = useCapability("dictation")
  const { data: components } = useComponents()
  const transcription = components?.find((c) => c.id === "transcription")
  const [offering, setOffering] = useState(false)

  const isSmall = size === "sm"
  const isIcon = variant === "icon"
  const sizing = isIcon
    ? isSmall
      ? "h-7 w-7 shrink-0"
      : "h-8 w-8 shrink-0"
    : isSmall
      ? "h-7 px-2.5 text-xs"
      : "h-8 px-3 text-xs"

  if (!dictation.available) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOffering(true)}
          title="Dictation needs speech to text"
          aria-label="Dictation needs speech to text"
          className={cn(
            "inline-flex items-center justify-center gap-1.5 rounded-md border border-dashed border-line-strong bg-raised font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink-1",
            sizing,
            className,
          )}
        >
          <Mic aria-hidden size={isSmall ? 13 : 15} className="shrink-0" />
          {!isIcon && label && <span>{label}</span>}
        </button>
        <Dialog open={offering} onOpenChange={setOffering}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Dictation needs speech to text</DialogTitle>
              <DialogDescription>
                A one-time download that turns your voice into text on this computer. Nothing
                you say leaves it.
              </DialogDescription>
            </DialogHeader>
            {transcription?.dictation_choices?.length ? (
              <DictationModelChoice
                transcription={transcription}
                onInstalled={() => setOffering(false)}
              />
            ) : (
              <InstallComponentButton componentId="transcription" onInstalled={() => setOffering(false)} />
            )}
          </DialogContent>
        </Dialog>
      </>
    )
  }

  return (
    <button
      type="button"
      onClick={toggleRecording}
      disabled={isTranscribing}
      title={isRecording ? "Stop recording" : title}
      aria-label={isRecording ? "Stop recording" : title}
      className={cn(
        "group relative inline-flex items-center justify-center gap-1.5 rounded-md border font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
        sizing,
        isRecording
          ? "border-negative/40 bg-negative-soft text-negative-fg hover:border-negative"
          : isTranscribing
            ? "border-hairline bg-sunken text-ink-1"
            : "border-hairline bg-raised text-ink-2 hover:border-line-strong hover:bg-hover hover:text-ink-1",
        className,
      )}
    >
      {isTranscribing ? (
        <>
          <Loader2 aria-hidden size={isSmall ? 12 : 14} className="shrink-0 animate-spin" />
          {!isIcon && <span className="text-caption font-medium">Transcribing...</span>}
        </>
      ) : isRecording ? (
        isIcon ? (
          <>
            <LevelBars className="group-hover:hidden" />
            <Square aria-hidden size={isSmall ? 10 : 11} className="hidden fill-current group-hover:block" />
          </>
        ) : (
          <span className="flex items-center gap-1.5 font-medium tracking-tight">
            <LevelBars />
            <span className="text-caption">{recordingLabel}</span>
            <span className="flex items-center justify-center rounded-sm bg-negative/20 p-0.5 group-hover:bg-negative/30">
              <Square aria-hidden size={isSmall ? 8 : 9} className="fill-current" />
            </span>
          </span>
        )
      ) : (
        <>
          <Mic aria-hidden size={isSmall ? 13 : 15} className="shrink-0" />
          {!isIcon && label && <span>{label}</span>}
        </>
      )}
    </button>
  )
}

/** The four animated level bars shown while recording (heights come from lum-voice-bar-* in index.css). */
function LevelBars({ className }: { className?: string }) {
  return (
    <span className={cn("flex h-3.5 items-center justify-center gap-0.5 px-0.5", className)} aria-hidden="true">
      {[1, 2, 3, 4].map((n) => (
        <span key={n} className={`w-0.5 rounded-full bg-negative lum-voice-bar-${n}`} />
      ))}
    </span>
  )
}
