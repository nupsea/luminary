import { useState } from "react"
import { Play, Trash2 } from "lucide-react"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { stripMarkdown } from "@/lib/utils"
import { QuestionList } from "./QuestionList"
import { ScoresTable } from "./ScoresTable"
import type { EvalRunFull, EvalRunSummary, FileQuestion, GoldenDatasetDetail } from "./types"

interface DatasetDetailProps {
  open: boolean
  detail?: GoldenDatasetDetail
  runs: Array<EvalRunSummary | EvalRunFull>
  loading: boolean
  loadingFile?: boolean
  fileQuestions?: FileQuestion[]
  fileTotal?: number
  source?: "db" | "file"
  onOpenChange: (open: boolean) => void
  onRun: () => void
  onDelete: () => void
  deleting: boolean
}

function FileQuestionList({ questions }: { questions: FileQuestion[] }) {
  if (questions.length === 0) {
    return <div className="text-ui text-ink-2">No questions in this dataset.</div>
  }
  return (
    <ul className="divide-y divide-hairline text-ui">
      {questions.map((q, i) => (
        <li key={i} className="py-2">
          <div className="font-medium text-ink-1">{stripMarkdown(q.q)}</div>
          {q.context_hint && <div className="mt-0.5 text-caption text-ink-2">{stripMarkdown(q.context_hint)}</div>}
        </li>
      ))}
    </ul>
  )
}

export function DatasetDetail({
  open,
  detail,
  runs,
  loading,
  loadingFile,
  fileQuestions,
  fileTotal,
  source,
  onOpenChange,
  onRun,
  onDelete,
  deleting,
}: DatasetDetailProps) {
  const isFile = source === "file" || detail?.source === "file"
  // Two clicks, not confirm(): a WKWebView answers native dialogs with false.
  const [armed, setArmed] = useState(false)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{detail?.name || "Dataset"}</SheetTitle>
          <SheetDescription>
            {isFile
              ? `file-backed golden -- ${fileTotal ?? detail?.generated_count ?? 0} questions`
              : detail
                ? `${detail.generated_count}/${detail.target_count} questions · ${detail.generator_model}`
                : "Loading dataset"}
          </SheetDescription>
        </SheetHeader>

        {loading || !detail ? (
          <div className="grid gap-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <div className="grid gap-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                <Badge variant={detail.status === "complete" ? "positive" : "info"}>{detail.status}</Badge>
                {detail.size && <Badge variant="neutral">{detail.size}</Badge>}
                {!isFile && (
                  <Badge variant="brand">{detail.source_document_ids.length} docs</Badge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!isFile && (
                  <Button
                    variant={armed ? "danger" : "ghost"}
                    size="md"
                    className={armed ? undefined : "text-negative-fg hover:text-negative-fg"}
                    disabled={deleting}
                    onClick={() => (armed ? onDelete() : setArmed(true))}
                    onBlur={() => setArmed(false)}
                  >
                    <Trash2 aria-hidden />
                    {armed ? "Click again to delete" : "Delete"}
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="md"
                  disabled={!isFile && detail.status !== "complete"}
                  onClick={onRun}
                >
                  <Play aria-hidden />
                  Run eval
                </Button>
              </div>
            </div>

            <section className="grid gap-2">
              <h2 className="text-ui font-semibold text-ink-1">Questions</h2>
              {isFile ? (
                loadingFile ? (
                  <Skeleton className="h-32 w-full" />
                ) : (
                  <FileQuestionList questions={fileQuestions ?? []} />
                )
              ) : (
                <QuestionList questions={detail.questions} />
              )}
            </section>

            <section className="grid gap-2">
              <h2 className="text-ui font-semibold text-ink-1">Past runs</h2>
              <ScoresTable runs={runs} />
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
