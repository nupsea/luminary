/**
 * A chapter's free-recall quiz in the reader (#630): answer in your own words, then the grader's
 * verdict, the reference answer and the passage it comes from.
 */

import { type ReactNode, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { detailFromError } from "@/lib/apiClient"
import {
  type Quiz,
  type QuizAnswer,
  answerRecall,
  fetchQuiz,
  finishQuiz,
  heldOutNote,
  nextUnanswered,
  suppliedNote,
  verdictLabel,
} from "@/lib/quizApi"

const BUILD_POLL_MS = 2000

export function RecallQuiz({
  quizId,
  onJumpToSource,
  onDone,
}: {
  quizId: string
  onJumpToSource: (sectionId: string) => void
  onDone: () => void
}) {
  const qc = useQueryClient()
  const key = ["quiz", quizId]
  const { data: quiz, error } = useQuery({
    queryKey: key,
    queryFn: () => fetchQuiz(quizId),
    refetchInterval: (q) => (q.state.data?.status === "building" ? BUILD_POLL_MS : false),
  })
  const [verdict, setVerdict] = useState<QuizAnswer | null>(null)

  function answered(res: QuizAnswer) {
    qc.setQueryData<Quiz>(key, (old) =>
      old && {
        ...old,
        questions: old.questions.map((q) => (q.position === res.question.position ? res.question : q)),
      },
    )
    setVerdict(res)
  }

  if (error) return <Failed>{detailFromError(error, "Could not load the quiz.").message}</Failed>
  if (!quiz) return <Writing />
  if (quiz.status === "error") {
    const message = quiz.error ?? "No question could be written."
    // Held out whole is the comparison working, not a failure.
    return quiz.held_out_sections > 0 && quiz.questions.length === 0 ? (
      <p className="text-sm text-muted-foreground">{message}</p>
    ) : (
      <Failed>{message}</Failed>
    )
  }

  const current = nextUnanswered(quiz)
  const held = heldOutNote(quiz.held_out_sections)
  return (
    <div data-testid="recall-quiz" className="space-y-4">
      {held && <p className="text-xs text-muted-foreground">{held}</p>}
      {verdict ? (
        <Verdict
          verdict={verdict}
          onJumpToSource={onJumpToSource}
          onNext={() => setVerdict(null)}
        />
      ) : current ? (
        <AnswerForm key={current.position} quizId={quizId} question={current} onAnswered={answered} />
      ) : quiz.status === "building" ? (
        <Writing />
      ) : (
        <Finished quiz={quiz} onDone={onDone} />
      )}
    </div>
  )
}

function AnswerForm({
  quizId,
  question,
  onAnswered,
}: {
  quizId: string
  question: Quiz["questions"][number]
  onAnswered: (res: QuizAnswer) => void
}) {
  const [text, setText] = useState("")
  const [grading, setGrading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setGrading(true)
    setError(null)
    try {
      onAnswered(await answerRecall(quizId, question.position, text))
    } catch (err) {
      setError(detailFromError(err, "Could not grade the answer.").message)
    } finally {
      setGrading(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-foreground">{question.stem}</p>
      <textarea
        aria-label="Your answer"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="In your own words"
        className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={() => void submit()} disabled={!text.trim() || grading}>
          {grading && <Loader2 className="animate-spin" />}
          {grading ? "Grading..." : "Check"}
        </Button>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </div>
  )
}

function Verdict({
  verdict,
  onJumpToSource,
  onNext,
}: {
  verdict: QuizAnswer
  onJumpToSource: (sectionId: string) => void
  onNext: () => void
}) {
  const { question } = verdict
  const grading = question.answer?.grading
  const reference = question.options[0]
  const set = grading ? suppliedNote(grading) : null
  return (
    <div data-testid="recall-verdict" className="space-y-3">
      <p className="text-sm font-medium text-foreground">{question.stem}</p>
      <p className="text-sm font-medium text-foreground">{verdictLabel(verdict.outcome)}</p>
      {set && <p className="text-xs text-muted-foreground">{set}</p>}
      {grading && <Points label="You had" points={grading.correct_points} />}
      {grading && <Points label="Missing" points={grading.missing_points} />}
      {grading && <Points label="Not what the passage says" points={grading.misconceptions} />}
      {reference && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Answer</p>
          <p className="text-sm text-foreground">{reference.text}</p>
          {reference.quote && (
            <blockquote className="border-l-2 border-border pl-3 text-xs text-muted-foreground">
              {reference.quote}
            </blockquote>
          )}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={onNext}>
          Next
        </Button>
        {question.section_id && (
          <Button variant="ghost" onClick={() => onJumpToSource(question.section_id!)}>
            Show in the text
          </Button>
        )}
      </div>
    </div>
  )
}

function Points({ label, points }: { label: string; points: string[] }) {
  if (points.length === 0) return null
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground">
        {points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  )
}

function Finished({ quiz, onDone }: { quiz: Quiz; onDone: () => void }) {
  const [closing, setClosing] = useState(false)
  const right = quiz.questions.filter((q) => q.answer?.outcome === "correct").length
  async function close() {
    setClosing(true)
    await finishQuiz(quiz.id).catch(() => undefined)
    onDone()
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground">
        {quiz.questions.length === 0
          ? "No question could be written from this chapter."
          : `${right} of ${quiz.questions.length} right.`}
      </p>
      <Button variant="primary" onClick={() => void close()} disabled={closing}>
        Done
      </Button>
    </div>
  )
}

function Writing() {
  return (
    <div data-testid="recall-quiz-writing" className="space-y-2">
      <p className="text-xs text-muted-foreground">Writing questions from the chapter...</p>
      <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
      <div className="h-16 w-full animate-pulse rounded bg-muted" />
    </div>
  )
}

function Failed({ children }: { children: ReactNode }) {
  return <p className="text-sm text-destructive">{children}</p>
}
