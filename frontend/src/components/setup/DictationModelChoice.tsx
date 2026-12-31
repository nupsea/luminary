// Dictation can use a larger Whisper model than audio import: an answer lasts seconds,
// and the small import model mishears accents. Choosing one installs Speech to text too.

import { ModelChoiceList } from "@/components/setup/ModelChoiceList"
import type { Component } from "@/lib/setupApi"

export function DictationModelChoice({
  transcription,
  onInstalled,
}: {
  transcription: Component
  onInstalled?: () => void
}) {
  return (
    <ModelChoiceList
      title="Dictation model"
      choices={transcription.dictation_choices ?? []}
      name={(choice) => choice.model}
      installId={(choice) => `dictation:${choice.model}`}
      isActive={(choice) => choice.selected && transcription.installed}
      extraBytes={transcription.installed ? 0 : transcription.size_bytes}
      useLabel="Use for dictation"
      usedLabel="Used for dictation"
      switched={(choice) => `Dictation now uses Whisper ${choice.model}`}
      onInstalled={onInstalled}
    />
  )
}
