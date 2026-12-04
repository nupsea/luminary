// GenerateButton -- single "Generate Cards" button with a
// chevron disclosure that reveals advanced options (mode, scope,
// section, count). Replaces the older GeneratePanel +
// SmartGeneratePanel split. The "smart" path picks a mode based on
// the learner's mastery via buildSmartGenerateParams.

import { useState } from "react"
import { ChevronDown, Loader2, Zap } from "lucide-react"

import { Button, IconButton } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { buildSmartGenerateParams, computeMasteryPct, selectSmartMode } from "@/lib/studyUtils"
import { cn } from "@/lib/utils"

import type { Flashcard, SectionItem } from "./types"

const COUNT_OPTIONS = [5, 10, 20, 50]
const SMART_MODE_LABEL: Record<string, string> = {
  basic: "basic cards",
  feynman: "Feynman-style questions",
  cloze: "cloze cards",
}

const GENERATE_MODE_OPTIONS = [
  { value: "basic", label: "Basic" },
  { value: "graph", label: "Graph (entities)" },
  { value: "cloze", label: "Cloze" },
  { value: "technical", label: "Technical" },
]

interface GenerateButtonProps {
  documentId: string
  sections: SectionItem[]
  cards: Flashcard[]
  onGenerate: (req: {
    scope: "full" | "section"
    section_heading: string | null
    count: number
    difficulty: "easy" | "medium" | "hard"
  }) => void
  onGenerateFromGraph: (k: number) => void
  onGenerateCloze: (sectionId: string, count: number) => void
  onGenerateTechnical: (req: {
    scope: "full" | "section"
    section_heading: string | null
    count: number
  }) => void
  isGenerating: boolean
  isClozeGenerating: boolean
}

export function GenerateButton({
  documentId,
  sections,
  cards,
  onGenerate,
  onGenerateFromGraph,
  onGenerateCloze,
  onGenerateTechnical,
  isGenerating,
  isClozeGenerating,
}: GenerateButtonProps) {
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [scope, setScope] = useState<"full" | "section">("full")
  const [sectionHeading, setSectionHeading] = useState<string | null>(null)
  const [mode, setMode] = useState<"basic" | "graph" | "cloze" | "technical">("basic")
  const [count, setCount] = useState(10)
  const [clozeSectionId, setClozeSectionId] = useState<string | null>(null)

  const masteryPct = computeMasteryPct(cards)
  const isAnyGenerating = isGenerating || isClozeGenerating

  function handleSmartGenerate() {
    const params = buildSmartGenerateParams(masteryPct, documentId)
    if (params.smart_mode === "feynman") {
      onGenerateFromGraph(5)
    } else if (params.smart_mode === "cloze") {
      const firstSection = sections[0]
      if (firstSection) {
        onGenerateCloze(firstSection.id, 5)
      } else {
        onGenerate({ scope: "full", section_heading: null, count: 10, difficulty: "medium" })
      }
    } else {
      onGenerate({
        scope: params.scope,
        section_heading: params.section_heading,
        count: params.count,
        difficulty: params.difficulty,
      })
    }
  }

  function handleAdvancedGenerate() {
    if (mode === "technical") {
      onGenerateTechnical({ scope, section_heading: sectionHeading, count })
    } else if (mode === "graph") {
      onGenerateFromGraph(5)
    } else if (mode === "cloze") {
      if (clozeSectionId) {
        onGenerateCloze(clozeSectionId, count)
      }
    } else {
      // No difficulty choice: a document card asks about one sentence code chose, so it
      // recalls what the text states whatever was asked for (#222).
      onGenerate({ scope, section_heading: sectionHeading, count, difficulty: "medium" })
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-px">
        <Button
          variant="primary"
          size="md"
          onClick={handleSmartGenerate}
          disabled={isAnyGenerating || !documentId}
          className="rounded-r-none"
        >
          {isAnyGenerating ? <Loader2 className="animate-spin" /> : <Zap />}
          Generate Cards
        </Button>
        <IconButton
          label="Generate options"
          variant="primary"
          size="md"
          aria-expanded={optionsOpen}
          onClick={() => setOptionsOpen((v) => !v)}
          disabled={!documentId}
          className="rounded-l-none"
        >
          <ChevronDown className={cn("transition-transform", optionsOpen && "rotate-180")} />
        </IconButton>
      </div>
      <span className="text-caption text-ink-2">
        {isAnyGenerating
          ? `Generating ${SMART_MODE_LABEL[selectSmartMode(masteryPct)]}...`
          : `Adaptive: ${SMART_MODE_LABEL[selectSmartMode(masteryPct)] ?? "basic cards"}`}
      </span>

      {optionsOpen && (
        <div className="mt-1 flex flex-wrap items-end gap-3 rounded-lg border border-hairline bg-sunken p-3">
          <Field label="Mode">
            <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              {GENERATE_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </Select>
          </Field>

          {mode === "basic" && (
            <Field label="Scope">
              <Select
                value={scope}
                onChange={(e) => {
                  const v = e.target.value as "full" | "section"
                  setScope(v)
                  if (v === "full") setSectionHeading(null)
                }}
              >
                <option value="full">Full document</option>
                <option value="section">By section</option>
              </Select>
            </Field>
          )}

          {mode === "basic" && scope === "section" && sections.length > 0 && (
            <Field label="Section">
              <Select
                value={sectionHeading ?? ""}
                onChange={(e) => setSectionHeading(e.target.value || null)}
                className="max-w-60"
              >
                <option value="">Select section...</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.heading}>{s.heading}</option>
                ))}
              </Select>
            </Field>
          )}

          {mode === "cloze" && (
            <Field label="Section (required)">
              <Select
                value={clozeSectionId ?? ""}
                onChange={(e) => setClozeSectionId(e.target.value || null)}
                className="max-w-60"
                required
              >
                <option value="">Select a section...</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.heading}</option>
                ))}
              </Select>
            </Field>
          )}

          <Field label="Count">
            <Select value={count} onChange={(e) => setCount(Number(e.target.value))}>
              {COUNT_OPTIONS.map((n) => (
                <option key={n} value={n}>{n} cards</option>
              ))}
            </Select>
          </Field>

          <Button
            variant="primary"
            onClick={handleAdvancedGenerate}
            disabled={
              isAnyGenerating ||
              (mode === "basic" && scope === "section" && !sectionHeading) ||
              (mode === "cloze" && !clozeSectionId)
            }
          >
            {isAnyGenerating && <Loader2 className="animate-spin" />}
            Generate
          </Button>
        </div>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-caption font-medium text-ink-2">
      {label}
      {children}
    </label>
  )
}
