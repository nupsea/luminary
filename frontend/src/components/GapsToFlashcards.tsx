import { CheckCircle2, Loader2 } from "lucide-react"
import { useState } from "react"
import { Link } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { ApiError, apiPost } from "@/lib/apiClient"
import { LOCAL_MODEL_DOWN } from "@/lib/engineModes"

type State = "idle" | "loading" | "done" | "error"

function errorDetail(err: unknown): string {
  if (!(err instanceof ApiError)) return "Request failed. Please try again."
  try {
    const parsed = JSON.parse(err.body) as { detail?: string }
    if (parsed.detail) return parsed.detail
  } catch {
    // body wasn't JSON
  }
  return err.status === 503 ? LOCAL_MODEL_DOWN : `HTTP ${err.status}`
}

/** Turns a chat card's gaps into flashcards (POST /flashcards/from-gaps), then links to Study. */
export function GapsToFlashcards({ gaps, documentId, label }: { gaps: string[]; documentId: string; label: string }) {
  const [state, setState] = useState<State>("idle")
  const [created, setCreated] = useState(0)
  const [error, setError] = useState("")

  async function run() {
    setState("loading")
    setError("")
    try {
      const body = await apiPost<{ created: number }>("/flashcards/from-gaps", { gaps, document_id: documentId })
      setCreated(body.created)
      setState("done")
    } catch (err) {
      setError(errorDetail(err))
      setState("error")
    }
  }

  if (state === "done") {
    return (
      <div className="flex flex-wrap items-center gap-2 text-ui text-positive-fg">
        <CheckCircle2 aria-hidden className="size-4 shrink-0" />
        <span>
          {created} flashcard{created !== 1 ? "s" : ""} added to your deck.
        </span>
        <Link to="/study" className="text-ink-1 underline underline-offset-2 hover:text-ink-2">
          Go to Study
        </Link>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1.5">
      {state === "error" && <p className="text-caption text-negative-fg">{error}</p>}
      <Button
        disabled={gaps.length === 0 || state === "loading"}
        onClick={() => void run()}
        className="self-start"
      >
        {state === "loading" && <Loader2 aria-hidden className="animate-spin" />}
        {state === "loading" ? "Adding..." : state === "error" ? "Retry" : label}
      </Button>
    </div>
  )
}
