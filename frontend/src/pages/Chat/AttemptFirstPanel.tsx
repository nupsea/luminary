/**
 * Shown in place of a held answer (#629): the learner's own attempt, then a hint, then the
 * answer. The answer is one tap away at every step; nothing is withheld, only delayed.
 */

import { useState } from "react"
import { PenLine } from "lucide-react"

import { Button } from "@/components/ui/button"
import { hintPassage } from "./attemptFirst"
import type { ChatMessage } from "./types"

export function AttemptFirstPanel({ msg, onReveal }: { msg: ChatMessage; onReveal: () => void }) {
  const [attempt, setAttempt] = useState("")
  const [hinted, setHinted] = useState(false)
  const hint = hintPassage(msg)

  return (
    <div className="space-y-2" data-testid="attempt-first">
      <p className="flex items-center gap-1.5 text-caption text-ink-2">
        <PenLine aria-hidden size={12} />
        Your answer first. Trying before reading the answer helps it stay.
      </p>
      <textarea
        value={attempt}
        onChange={(e) => setAttempt(e.target.value)}
        rows={3}
        placeholder="What do you think?"
        aria-label="Your answer"
        className="w-full resize-y rounded-lg border border-hairline bg-raised p-2 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
      />
      {hinted && hint && (
        <blockquote className="border-l-2 border-hairline pl-3 text-ui text-ink-2">
          {hint.heading && <span className="block text-caption text-ink-3">{hint.heading}</span>}
          {hint.excerpt}
        </blockquote>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={onReveal} disabled={msg.isStreaming}>
          {msg.isStreaming ? "Answer coming..." : attempt.trim() ? "Compare with the answer" : "Show answer"}
        </Button>
        {hint && !hinted && (
          <Button variant="ghost" onClick={() => setHinted(true)}>
            Hint
          </Button>
        )}
      </div>
    </div>
  )
}
