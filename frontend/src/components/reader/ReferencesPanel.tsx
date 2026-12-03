/**
 * ReferencesPanel -- 
 *
 * Shows web references for a document, grouped into three tiers:
 *  1. Verified (is_valid=true) -- green check badge
 *  2. Unchecked (is_valid=null) -- amber spinner during validation
 *  3. Unavailable (is_valid=false) -- collapsed accordion, strikethrough, not clickable
 *
 * Auto-triggers validation on mount if any refs have is_valid=null.
 */

import { useState, useEffect } from "react"
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query"
import { ExternalLink, RefreshCw, CheckCircle2, AlertCircle, ChevronRight, Loader2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const SMALL_ACTION = "h-7 gap-1 px-2 text-caption [&_svg]:size-3"
const TIER_HEADING = "flex items-center gap-1 text-eyebrow font-semibold uppercase"

import { apiGet, apiPost } from "@/lib/apiClient"

// Local types: the generated WebReferenceItem types `source_quality`
// as plain `string` (loosened from the backend's literal), and
// `is_valid` / `last_checked_at` as `?: T | null | undefined` rather
// than `: T | null`. Both differences cascade into the UI's typed
// badge map and panel state, so we keep the narrower local shape.

type SourceQuality = "official_docs" | "spec" | "academic" | "encyclopedia" | "wiki" | "tutorial" | "blog" | "unknown"

interface WebReferenceItem {
  id: string
  section_id: string | null
  term: string
  url: string
  title: string
  excerpt: string
  source_quality: SourceQuality
  is_llm_suggested: boolean
  is_valid: boolean | null
  last_checked_at: string | null
  created_at: string
  is_outdated: boolean
}

interface DocumentReferencesResponse {
  document_id: string
  references: WebReferenceItem[]
}

// Quality badge helpers

const QUALITY_LABEL: Record<SourceQuality, string> = {
  official_docs: "Official",
  spec: "Spec",
  academic: "Academic",
  encyclopedia: "Encyclopedia",
  wiki: "Wiki",
  tutorial: "Tutorial",
  blog: "Blog",
  unknown: "Unknown",
}

// Primary sources read as info; the rest stay neutral. The colour marks provenance, not truth.
const QUALITY_VARIANT: Record<SourceQuality, "info" | "neutral"> = {
  official_docs: "info",
  spec: "info",
  academic: "info",
  encyclopedia: "neutral",
  wiki: "neutral",
  tutorial: "neutral",
  blog: "neutral",
  unknown: "neutral",
}

function QualityBadge({ quality }: { quality: SourceQuality }) {
  return <Badge variant={QUALITY_VARIANT[quality]}>{QUALITY_LABEL[quality]}</Badge>
}

// Validation status badge

function ValidationBadge({ isValid, isValidating }: { isValid: boolean | null; isValidating: boolean }) {
  if (isValid === true) {
    return (
      <Badge variant="positive" className="gap-0.5">
        <CheckCircle2 aria-hidden size={9} />
        Verified
      </Badge>
    )
  }
  if (isValid === null) {
    return (
      <Badge variant="caution" className="gap-0.5">
        {isValidating ? <Loader2 aria-hidden size={9} className="animate-spin" /> : <AlertCircle aria-hidden size={9} />}
        {isValidating ? "Checking..." : "Unverified"}
      </Badge>
    )
  }
  // is_valid === false -- shown in unavailable section, no badge needed inline
  return null
}

// Single reference row

function ReferenceRow({
  ref: item,
  documentId,
  isValidating,
  unavailable,
}: {
  ref: WebReferenceItem
  documentId: string
  isValidating: boolean
  unavailable?: boolean
}) {
  const queryClient = useQueryClient()

  async function handleRefresh() {
    if (!item.section_id) return
    try {
      await apiPost(
        `/references/sections/${item.section_id}/refresh?document_id=${documentId}`,
      )
      void queryClient.invalidateQueries({ queryKey: ["doc-references", documentId] })
    } catch {
      // non-fatal
    }
  }

  return (
    <div className={cn("group flex flex-col gap-0.5 rounded-lg border border-hairline p-2 text-caption", unavailable && "opacity-60")}>
      <div className="flex items-start justify-between gap-2">
        {unavailable ? (
          <span className="flex min-w-0 items-center gap-1 font-medium text-ink-2 line-through">
            <ExternalLink aria-hidden size={11} className="shrink-0" />
            <span className="truncate">{item.title}</span>
          </span>
        ) : (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-w-0 items-center gap-1 font-medium text-ink-1 underline-offset-2 hover:underline"
          >
            <ExternalLink aria-hidden size={11} className="shrink-0 text-ink-3" />
            <span className="truncate">{item.title}</span>
          </a>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <QualityBadge quality={item.source_quality} />
          <ValidationBadge isValid={item.is_valid} isValidating={isValidating} />
          {item.is_outdated && !unavailable && (
            <Button
              onClick={() => void handleRefresh()}
              title="Re-run extraction for this section"
              className="h-5 gap-0.5 border-caution/40 px-1.5 text-eyebrow tracking-normal text-caution-fg [&_svg]:size-2.5"
            >
              <RefreshCw aria-hidden />
              Outdated?
            </Button>
          )}
        </div>
      </div>
      {item.term && (
        <span className="text-ink-2">
          Term: <span className="font-medium text-ink-1">{item.term}</span>
        </span>
      )}
      {item.excerpt && !unavailable && (
        <p className="line-clamp-2 text-ink-2">{item.excerpt}</p>
      )}
    </div>
  )
}

interface ReferencesPanelProps {
  documentId: string
}

export function ReferencesPanel({ documentId }: ReferencesPanelProps) {
  const queryClient = useQueryClient()
  const [unavailableOpen, setUnavailableOpen] = useState(false)

  // Fetch all refs including invalid
  const { data, isLoading, isError } = useQuery<DocumentReferencesResponse>({
    queryKey: ["doc-references", documentId],
    queryFn: () =>
      apiGet<DocumentReferencesResponse>(
        `/references/documents/${documentId}?include_invalid=true`,
      ),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  })

  const references = data?.references ?? []

  // Job status — only queried when refs are empty; polls while pending/running
  const { data: jobStatusData } = useQuery<{ status: string | null }>({
    queryKey: ["doc-refs-job-status", documentId],
    queryFn: () =>
      apiGet<{ status: string | null }>(`/references/documents/${documentId}/job-status`),
    enabled: !isLoading && !isError && references.length === 0,
    refetchInterval: (query) => {
      const s = query.state.data?.status
      return s === "pending" || s === "running" ? 3000 : false
    },
    staleTime: 0,
    refetchOnWindowFocus: false,
  })

  // Validation mutation
  const validateMutation = useMutation({
    mutationFn: () =>
      apiPost(`/references/documents/${documentId}/validate`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["doc-references", documentId] })
    },
  })

  // Refresh mutation (re-extract + validate)
  const refreshMutation = useMutation({
    mutationFn: () =>
      apiPost(`/references/documents/${documentId}/refresh`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["doc-references", documentId] })
    },
  })

  // Auto-trigger validation on mount if any refs have is_valid=null
  const hasUnchecked = references.some((r) => r.is_valid === null)

  useEffect(() => {
    if (hasUnchecked && !validateMutation.isPending) {
      validateMutation.mutate()
    }
    // Only trigger once on mount when unchecked refs are detected
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUnchecked])

  const isValidating = validateMutation.isPending
  const jobStatus = jobStatusData?.status ?? null

  // Loading state
  if (isLoading) {
    return (
      <div className="flex flex-col gap-3 p-1">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-1">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ))}
      </div>
    )
  }

  // Error state
  if (isError) {
    return (
      <Notice className="text-caption">References unavailable. Please try again later.</Notice>
    )
  }

  // Empty state — branch on job status
  if (references.length === 0) {
    if (jobStatus === "pending" || jobStatus === "running") {
      return (
        <div role="status" className="flex items-center gap-2 text-caption text-ink-2">
          <Loader2 aria-hidden size={12} className="shrink-0 animate-spin" />
          Extracting references...
        </div>
      )
    }
    if (jobStatus === "failed") {
      return (
        <div className="flex flex-col gap-2">
          <p role="alert" className="text-caption text-negative-fg">Reference extraction failed.</p>
          <Button
            onClick={() => {
              refreshMutation.mutate()
              void queryClient.invalidateQueries({ queryKey: ["doc-refs-job-status", documentId] })
            }}
            disabled={refreshMutation.isPending}
            className={cn(SMALL_ACTION, "w-fit")}
          >
            <RefreshCw aria-hidden className={refreshMutation.isPending ? "animate-spin" : ""} />
            Retry
          </Button>
        </div>
      )
    }
    return (
      <p className="text-caption text-ink-2">
        No references found for this document.
      </p>
    )
  }

  // Split into tiers
  const verified = references.filter((r) => r.is_valid === true)
  const unchecked = references.filter((r) => r.is_valid === null)
  const unavailable = references.filter((r) => r.is_valid === false)

  return (
    <div className="flex flex-col gap-4">
      {/* Refresh button */}
      <div className="flex items-center justify-end">
        <Button onClick={() => refreshMutation.mutate()} disabled={refreshMutation.isPending} className={SMALL_ACTION}>
          <RefreshCw aria-hidden className={refreshMutation.isPending ? "animate-spin" : ""} />
          Refresh references
        </Button>
      </div>

      {/* Verified tier */}
      {verified.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className={cn(TIER_HEADING, "text-positive-fg")}>
            <CheckCircle2 aria-hidden size={11} />
            Verified ({verified.length})
          </h4>
          {verified.map((ref) => (
            <ReferenceRow key={ref.id} ref={ref} documentId={documentId} isValidating={false} />
          ))}
        </div>
      )}

      {/* Unchecked tier */}
      {unchecked.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className={cn(TIER_HEADING, "text-caution-fg")}>
            {isValidating ? <Loader2 aria-hidden size={11} className="animate-spin" /> : <AlertCircle aria-hidden size={11} />}
            {isValidating ? `Checking (${unchecked.length})` : `Unverified (${unchecked.length})`}
          </h4>
          {unchecked.map((ref) => (
            <ReferenceRow key={ref.id} ref={ref} documentId={documentId} isValidating={isValidating} />
          ))}
        </div>
      )}

      {/* Unavailable tier (collapsed accordion) */}
      {unavailable.length > 0 && (
        <div className="flex flex-col gap-2">
          <Button
            variant="ghost"
            aria-expanded={unavailableOpen}
            onClick={() => setUnavailableOpen((o) => !o)}
            className={cn(TIER_HEADING, "h-6 w-fit px-1 text-ink-2 [&_svg]:size-3")}
          >
            <ChevronRight aria-hidden className={cn("transition-transform", unavailableOpen && "rotate-90")} />
            Unavailable ({unavailable.length})
          </Button>
          {unavailableOpen &&
            unavailable.map((ref) => (
              <ReferenceRow
                key={ref.id}
                ref={ref}
                documentId={documentId}
                isValidating={false}
                unavailable
              />
            ))}
        </div>
      )}

      {/* Validation/refresh error */}
      {(validateMutation.isError || refreshMutation.isError) && (
        <p role="alert" className="text-caption text-negative-fg">
          {validateMutation.isError ? "Validation failed." : "Refresh failed."} Please try again.
        </p>
      )}
    </div>
  )
}
