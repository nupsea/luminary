import { Check, Loader2, Terminal, X } from "lucide-react"
import { useRef, useState } from "react"

import { ApiError, apiPost, request } from "@/lib/apiClient"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"

const SMALL = "h-6 gap-1 px-2 text-caption [&_svg]:size-2.5"

interface CodeExecuteResult {
  stdout: string
  stderr: string
  exit_code: number
  elapsed_ms: number
  prediction_correct: boolean | null
  prediction_diff: string | null
}

function extractCodeFromPreview(preview: string): string {
  const match = /```[\w]*\n([\s\S]*?)(?:```|$)/.exec(preview)
  const code = match ? match[1] : preview
  return code.slice(0, 2000)
}

interface PredictPanelProps {
  sectionId: string
  documentId: string
  preview: string
}

export function PredictPanel({ sectionId: _sectionId, documentId, preview }: PredictPanelProps) {
  const [predictOpen, setPredictOpen] = useState(false)
  const [expectedOutput, setExpectedOutput] = useState("")
  const [isRunning, setIsRunning] = useState(false)
  const [runResult, setRunResult] = useState<CodeExecuteResult | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [createCardOpen, setCreateCardOpen] = useState(false)
  const [createSuccess, setCreateSuccess] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const code = extractCodeFromPreview(preview)

  async function handleRunAndCompare() {
    setIsRunning(true)
    setRunError(null)
    setRunResult(null)
    setCreateCardOpen(false)
    setCreateSuccess(false)
    setCreateError(null)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      const data = await request<CodeExecuteResult>("/code/execute", {
        method: "POST",
        signal: controller.signal,
        body: {
          code,
          language: "python",
          expected_output: expectedOutput.trim() !== "" ? expectedOutput : undefined,
          document_id: documentId,
        },
      })
      setRunResult(data)
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") {
        // user-cancelled
      } else if (err instanceof ApiError) {
        let detail = `Execution failed (HTTP ${err.status})`
        try {
          const body = JSON.parse(err.body) as { detail?: string }
          if (body.detail) detail = body.detail
        } catch {
          // body wasn't JSON
        }
        setRunError(detail)
      } else {
        setRunError("Execution failed. Check your connection.")
      }
    } finally {
      setIsRunning(false)
      abortRef.current = null
    }
  }

  function handleKill() {
    abortRef.current?.abort()
    setIsRunning(false)
    setRunError("Execution cancelled.")
  }

  async function handleCreateFlashcard() {
    if (!runResult) return
    setCreateError(null)
    const question = `What does this code output?\n\n\`\`\`python\n${code.slice(0, 500)}\n\`\`\``
    const answer = `Correct output:\n${runResult.stdout}${runResult.prediction_diff ? `\n\nDiff:\n${runResult.prediction_diff}` : ""}`
    try {
      await apiPost("/flashcards/create-trace", {
        question,
        answer,
        source_excerpt: code.slice(0, 500),
        document_id: documentId,
      })
      setCreateSuccess(true)
      setCreateCardOpen(false)
    } catch {
      setCreateError("Failed to create flashcard. Please try again.")
    }
  }

  if (!predictOpen) {
    return (
      <Button onClick={() => setPredictOpen(true)} title="Predict the output before running" className={cn(SMALL, "mt-1.5")}>
        <Terminal aria-hidden />
        Predict
      </Button>
    )
  }

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-md border border-hairline bg-sunken p-2">
      <div className="flex items-center justify-between">
        <span className="text-caption font-medium text-ink-1">What will this output?</span>
        <IconButton
          label="Close predict panel"
          tooltip={false}
          onClick={() => { setPredictOpen(false); setRunResult(null); setRunError(null); setCreateCardOpen(false); setCreateSuccess(false) }}
          className="size-6 [&_svg]:size-3"
        >
          <X />
        </IconButton>
      </div>

      <textarea
        value={expectedOutput}
        onChange={(e) => setExpectedOutput(e.target.value)}
        placeholder="Type your prediction..."
        aria-label="Your prediction"
        rows={2}
        className="w-full resize-none rounded-sm border border-hairline bg-raised px-2 py-1 font-mono text-caption text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
      />

      <div className="flex gap-2">
        <Button variant="primary" onClick={() => void handleRunAndCompare()} disabled={isRunning} className={SMALL}>
          {isRunning && <Loader2 aria-hidden className="animate-spin" />}
          {isRunning ? "Running..." : "Run and Compare"}
        </Button>
        {isRunning && (
          <Button onClick={handleKill} className={cn(SMALL, "text-danger hover:border-danger/40")}>
            Kill
          </Button>
        )}
      </div>

      {runError && (
        <Notice
          tone="negative"
          className="px-2 py-1 text-caption"
          action={<Button onClick={() => void handleRunAndCompare()} className={SMALL}>Retry</Button>}
        >
          {runError}
        </Notice>
      )}

      {runResult && (
        <div className="flex flex-col gap-1.5">
          <div>
            <span className="text-xs text-muted-foreground">Output:</span>
            <pre className="mt-0.5 overflow-auto rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground">
              {runResult.stdout || <em className="text-muted-foreground">(no output)</em>}
            </pre>
          </div>

          {runResult.stderr && (
            <div>
              <span className="text-xs text-muted-foreground">stderr:</span>
              <pre className="mt-0.5 overflow-auto rounded border border-destructive/40 bg-destructive/5 px-2 py-1 font-mono text-xs text-destructive">
                {runResult.stderr}
              </pre>
            </div>
          )}

          {runResult.prediction_correct !== null && (
            <>
              {runResult.prediction_correct ? (
                <div role="status" className="flex items-center gap-1.5 rounded-sm border border-positive/40 bg-positive-soft px-2 py-1 text-caption text-positive-fg">
                  <Check aria-hidden size={12} />
                  Your prediction was correct!
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <div role="status" className="rounded-sm border border-caution/40 bg-caution-soft px-2 py-1 text-caption text-caution-fg">
                    Your prediction was wrong.
                    {runResult.prediction_diff && (
                      <pre className="mt-1 overflow-auto font-mono text-caption">
                        {runResult.prediction_diff}
                      </pre>
                    )}
                  </div>

                  {!createSuccess && (
                    <div className="flex flex-col gap-1">
                      {!createCardOpen ? (
                        <Button onClick={() => setCreateCardOpen(true)} className={cn(SMALL, "self-start")}>
                          Create flashcard from this mistake?
                        </Button>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {createError && (
                            <p role="alert" className="text-caption text-negative-fg">{createError}</p>
                          )}
                          <div className="flex gap-2">
                            <Button variant="primary" onClick={() => void handleCreateFlashcard()} className={SMALL}>
                              <Check aria-hidden />
                              Create Flashcard
                            </Button>
                            <Button onClick={() => { setCreateCardOpen(false); setCreateError(null) }} className={SMALL}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {createSuccess && (
                    <p role="status" className="text-caption text-positive-fg">Flashcard created!</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!runResult && !isRunning && !runError && (
        <p className="text-xs text-muted-foreground">
          Type your prediction and click "Run and Compare" to see the result.
        </p>
      )}
    </div>
  )
}
