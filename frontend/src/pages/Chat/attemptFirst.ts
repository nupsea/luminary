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

// A sentence of prose runs under ~35 words; past that the hint is a paragraph, and a whole cited
// chunk is usually the answer itself.
const HINT_MAX_CHARS = 200

/** The opening of a quote, verbatim: its first sentence, cut at a word if that runs long. */
export function openingOf(text: string): string {
  const first = text.trim().split(/(?<=[.!?])\s+/)[0]
  if (first.length <= HINT_MAX_CHARS) return first
  const cut = first.slice(0, HINT_MAX_CHARS)
  const word = cut.lastIndexOf(" ")
  return `${word > 0 ? cut.slice(0, word) : cut}...`
}

/** The hint: the opening of the first passage the answer cites, quoted from the source (I-33). */
export function hintPassage(msg: ChatMessage): { heading: string; excerpt: string } | null {
  const cited = (msg.citations ?? []).find((c) => c.excerpt.trim())
  return cited ? { heading: cited.section_heading, excerpt: openingOf(cited.excerpt) } : null
}
