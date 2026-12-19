/**
 * Free-recall quizzes (#630): a chapter's questions answered in the learner's own words and
 * graded against the passage. Multiple choice has no screen; it stays Cloud-only on the API.
 */

import { apiGet, apiPost } from "@/lib/apiClient"
import type { components } from "@/types/api"

export type Quiz = components["schemas"]["QuizResponse"]
export type QuizQuestion = components["schemas"]["QuizQuestion"]
export type QuizAnswer = components["schemas"]["QuizAnswerResponse"]
export type RecallGrading = components["schemas"]["QuizRecallGrading"]

/** Questions a chapter quiz asks for; fewer come back when sections are held out. */
const RECALL_QUIZ_QUESTIONS = 5

export const startRecallQuiz = (documentId: string, chapterId: string) =>
  apiPost<Quiz>("/study/quizzes", {
    document_id: documentId,
    scope_type: "chapter",
    scope_ref: chapterId,
    question_kinds: "recall",
    question_count: RECALL_QUIZ_QUESTIONS,
    mode: "practice",
  })

export const fetchQuiz = (quizId: string) => apiGet<Quiz>(`/study/quizzes/${quizId}`)

export const answerRecall = (quizId: string, position: number, text: string) =>
  apiPost<QuizAnswer>(`/study/quizzes/${quizId}/answers`, { position, answer_text: text })

export const finishQuiz = (quizId: string) => apiPost<Quiz>(`/study/quizzes/${quizId}/finish`)

/** The first question not yet answered, or null when every written one is. */
export function nextUnanswered(quiz: Quiz): QuizQuestion | null {
  return quiz.questions.find((q) => !q.answer) ?? null
}

/** Why fewer sections are asked about than the chapter has; null when none is held out. */
export function heldOutNote(sections: number): string | null {
  if (sections <= 0) return null
  const which = sections === 1 ? "1 section is" : `${sections} sections are`
  return `${which} held out, to measure whether quizzing helps you remember.`
}

export function verdictLabel(outcome: QuizAnswer["outcome"]): string {
  return outcome === "correct" ? "Right" : outcome === "partial" ? "Partly right" : "Not right"
}

/** What the grader set aside, in words; null when it read the whole answer. */
export function suppliedNote(grading: RecallGrading): string | null {
  if (grading.refused === "supplied") {
    return "Only text from the passage or the question, so there was nothing of yours to grade."
  }
  if (grading.supplied_words > 0) {
    return `${grading.supplied_words} words copied from the passage or question were not counted.`
  }
  return null
}
