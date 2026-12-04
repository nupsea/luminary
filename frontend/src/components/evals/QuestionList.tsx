import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import { stripMarkdown } from "@/lib/utils"
import type { GoldenQuestion } from "./types"

interface QuestionListProps {
  questions: GoldenQuestion[]
}

export function QuestionList({ questions }: QuestionListProps) {
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())

  if (questions.length === 0) {
    return <div className="rounded-md border border-dashed border-hairline p-4 text-ui text-ink-2">No questions.</div>
  }

  return (
    <div className="divide-y divide-hairline rounded-md border border-hairline">
      {questions.map((question) => {
        const open = openIds.has(question.id)
        return (
          <button
            key={question.id}
            type="button"
            aria-expanded={open}
            className="block w-full px-3 py-2 text-left hover:bg-hover"
            onClick={() => {
              const next = new Set(openIds)
              if (open) next.delete(question.id)
              else next.add(question.id)
              setOpenIds(next)
            }}
          >
            <div className="flex items-start gap-2">
              {open ? (
                <ChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
              ) : (
                <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
              )}
              <div className="min-w-0 flex-1">
                <div className="line-clamp-2 text-ui font-medium text-ink-1">
                  {stripMarkdown(question.question)}
                </div>
                {open && (
                  <div className="mt-2 flex flex-col gap-2 text-caption text-ink-2">
                    <div>
                      <span className="font-medium text-ink-1">Answer: </span>
                      {stripMarkdown(question.ground_truth_answer)}
                    </div>
                    <div>
                      <span className="font-medium text-ink-1">Hint: </span>
                      {stripMarkdown(question.context_hint)}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </button>
        )
      })}
    </div>
  )
}
