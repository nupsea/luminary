// Shared types for the Chat page and its sub-modules.
// API shapes prefer generated `src/types/api.ts`; only
// types not covered by REST schemas (SSE event payloads, UI-only
// state) remain inline below.

import type { components } from "@/types/api"
import type { GapCardData } from "@/components/GapResultCard"
import type { SourceCitation } from "@/components/SourceCitationChips"
import type { TeachBackCardData } from "@/components/TeachBackResultCard"

// Local-only: minimal subset reused across pages (Study/Chat). The
// generated DocumentListItem is fine but carries many more fields.
export interface DocListItem {
  id: string
  title: string
}

export type SuggestionsResponse = components["schemas"]["SuggestionResponse"]
export type WebSearchSettings = components["schemas"]["WebSearchSettingsResponse"]

// Local-only: emitted by the QA SSE stream, not the REST schema.
export interface Citation {
  document_title: string | null
  section_heading: string
  page: number
  excerpt: string
  version_mismatch?: boolean
}

// Local-only: SSE stream payload (web_augment_node), not in OpenAPI.
export interface WebSource {
  url: string
  title: string
  content: string
  domain: string
  version_info: string
}

// retrieval transparency metadata emitted by backend as 'transparency' SSE event
export interface TransparencyInfo {
  confidence_level: string
  strategy_used: string
  chunk_count: number
  section_count: number
  augmented: boolean
}

export type Confidence = "high" | "medium" | "low"

export type AnyCardData = GapCardData | TeachBackCardData

// What the answer cost and what left the machine. The Settings routing table says
// where work runs in general; this says what happened for this answer, which is the
// version a reader can check. `engine` comes from the backend's `is_on_device`, the
// same one the table uses, so the two cannot disagree. "none" is a reply Luminary
// wrote itself, with no model call.
export interface AnswerReceipt {
  engine: "local" | "cloud" | "none"
  model: string | null
  ttft_seconds: number | null
  total_seconds: number
  passages_sent: number | null
  context_chars: number | null
  context_budget_tokens: number | null
  context_budget_reason: string | null
}

export interface ChatMessage {
  id: string
  role: "user" | "assistant"
  text: string
  type?: "text" | "card" | "divider"
  cardData?: AnyCardData
  citations?: Citation[]
  confidence?: Confidence
  not_found?: boolean
  isStreaming?: boolean
  image_ids?: string[]
  web_sources?: WebSource[]
  source_citations?: SourceCitation[]
  transparency?: TransparencyInfo
  // Set when the question was answered directly without document grounding
  direct?: boolean
  // What this answer cost and what was sent for it.
  receipt?: AnswerReceipt
  // Non-fatal routing notice, e.g. answered locally because the cloud provider
  // was unreachable. Shown inline above the answer.
  notice?: string
  // What the answer is waiting for, shown until its first words.
  progress?: string
  // Set when the server cut the answer short because the model began repeating itself.
  stopped?: "repetition"
  // The answer's general-knowledge part, set apart from its citations (#443);
  // "all" when nothing in the answer came from the documents.
  general_knowledge?: string
  outside_documents?: "all" | "part"
  // Set when this turn failed (network, LLM unavailable, ...). Carries the
  // message to show and the question to re-send via the inline Retry button.
  error?: string
  /** Why it failed, from the server; "model_missing" offers the model choice in place. */
  errorReason?: string
  failedQuestion?: string
  /** Waiting behind the learner's own attempt (attempt first, #629) until they reveal it. */
  held?: boolean
}


export interface CloudProvider {
  name: string
  available: boolean
}

export interface LLMSettings {
  processing_mode: string
  active_model: string
  available_local_models: string[]
  cloud_providers: CloudProvider[]
  // Raw saved config (present in the response) -- used to resolve the effective
  // model and to offer the right cloud models.
  mode?: string
  provider?: string
  model?: string
}
