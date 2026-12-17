/**
 * Attempt first (#629): in a study conversation, an answer about the section being read waits
 * behind the learner's own attempt in the sections drawn "on". The answer is the same request
 * either way; only when it is shown differs, so citations and grounding cannot.
 */

import type { ChatMessage } from "./types"

/** Held behind an attempt: only a written answer. A card, an error or "not found" shows as is. */
export function isHeld(msg: ChatMessage): boolean {
  return Boolean(msg.held) && msg.role === "assistant" && msg.type !== "card" && !msg.error && !msg.not_found
}

/** The hint: the first passage the answer cites, as quoted from the source (I-33). */
export function hintPassage(msg: ChatMessage): { heading: string; excerpt: string } | null {
  const cited = (msg.citations ?? []).find((c) => c.excerpt.trim())
  return cited ? { heading: cited.section_heading, excerpt: cited.excerpt.trim() } : null
}
