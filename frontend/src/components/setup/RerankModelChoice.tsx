// Answer ranking can run on a larger reranker that finds the answering passage more
// often and makes every search several seconds slower. The learner chooses (#446).

import { ModelChoiceList } from "@/components/setup/ModelChoiceList"
import type { Component } from "@/lib/setupApi"

const NAMES = { standard: "Standard", accurate: "Accurate" } as const

export function RerankModelChoice({ reranker }: { reranker: Component }) {
  const choices = reranker.rerank_choices ?? []
  // A choice reranks once it is on disk; until then the standard model does.
  const inUse = choices.find((c) => c.selected && c.installed)?.model ?? "standard"
  return (
    <ModelChoiceList
      title="Ranking model"
      choices={choices}
      name={(choice) => NAMES[choice.model]}
      installId={(choice) => `reranker:${choice.model}`}
      isActive={(choice) => choice.model === inUse}
      useLabel="Use for answer ranking"
      usedLabel="Used for answer ranking"
      switched={(choice) => `Answer ranking now uses the ${NAMES[choice.model].toLowerCase()} model`}
    />
  )
}
