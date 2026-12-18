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

const VERDICT_INK: Record<QuizAnswer["outcome"], string> = {
  correct: "text-answer-right-fg",
  partial: "text-answer-partial-fg",
  wrong: "text-answer-wrong-fg",
}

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
      <p className="text-body text-ink-2">{message}</p>
    ) : (
      <Failed>{message}</Failed>
    )
  }

  const current = nextUnanswered(quiz)
  const held = heldOutNote(quiz.held_out_sections)
  return (
    <div data-testid="recall-quiz" className="space-y-4">
      {held && <p className="text-caption text-ink-2">{held}</p>}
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
      <p className="text-body font-medium text-ink-1">{question.stem}</p>
      <textarea
        aria-label="Your answer"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="In your own words"
        className="w-full resize-y rounded-lg border border-hairline bg-raised px-3 py-2 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
      />
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={() => void submit()} disabled={!text.trim() || grading}>
          {grading && <Loader2 className="animate-spin" />}
          {grading ? "Grading..." : "Check"}
        </Button>
        {error && <p className="text-ui text-negative-fg">{error}</p>}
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
  const supplied = grading ? suppliedNote(grading) : null
  return (
    <div data-testid="recall-verdict" className="space-y-3">
      <p className="text-body font-medium text-ink-1">{question.stem}</p>
      <p className={`text-body font-semibold ${VERDICT_INK[verdict.outcome]}`}>
        {verdictLabel(verdict.outcome)}
      </p>
      {supplied && <p className="text-caption text-ink-2">{supplied}</p>}
      {grading && <Points label="You had" points={grading.correct_points} />}
      {grading && <Points label="Missing" points={grading.missing_points} />}
      {grading && <Points label="Not what the passage says" points={grading.misconceptions} />}
      {reference && (
        <div className="space-y-1">
          <p className="text-caption text-ink-2">Answer</p>
          <p className="text-body text-ink-1">{reference.text}</p>
          {reference.quote && (
            <blockquote className="border-l-2 border-hairline pl-3 text-ui text-ink-2">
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
      <p className="text-caption text-ink-2">{label}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-body text-ink-1">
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
      <p className="text-body text-ink-1">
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
      <p className="text-caption text-ink-2">Writing questions from the chapter...</p>
      <div className="h-4 w-3/4 animate-pulse rounded bg-sunken" />
      <div className="h-16 w-full animate-pulse rounded bg-sunken" />
    </div>
  )
}

function Failed({ children }: { children: ReactNode }) {
  return <p className="text-body text-negative-fg">{children}</p>
}
