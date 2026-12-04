import { useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"

interface QuizQuestionCardProps {
  question: string
  contextHint: string
  documentId: string
  error?: string
  onSubmit: (answer: string) => void
}

export function QuizQuestionCard({
  question,
  contextHint,
  error,
  onSubmit,
}: QuizQuestionCardProps) {
  const [answer, setAnswer] = useState("")
  const [submitted, setSubmitted] = useState(false)

  if (error) return <Notice tone="caution">{error}</Notice>

  function handleSubmit() {
    if (!answer.trim() || submitted) return
    setSubmitted(true)
    onSubmit(`My answer: ${answer.trim()}`)
  }

  return (
    <div className="flex flex-col gap-2 border-l-2 border-info pl-3">
      <Badge variant="info" className="self-start">
        Quiz
      </Badge>
      <p className="text-ui font-semibold text-ink-1">{question}</p>
      {!submitted ? (
        <>
          <Textarea
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="Type your answer..."
            aria-label="Your answer"
            rows={2}
            className="min-h-0 resize-none"
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.ctrlKey) {
                e.preventDefault()
                handleSubmit()
              }
            }}
          />
          <Button variant="primary" onClick={handleSubmit} disabled={!answer.trim()} className="w-full">
            Submit answer
          </Button>
        </>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-caption text-ink-2">Answer submitted.</p>
          {contextHint && <p className="border-l-2 border-hairline pl-2 text-caption text-ink-2">{contextHint}</p>}
        </div>
      )}
    </div>
  )
}
