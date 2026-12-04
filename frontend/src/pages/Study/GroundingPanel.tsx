// GroundingPanel -- how many of this deck's cards can prove where they came from.
//
// The review screen presents `source_excerpt` under a heading that reads "Source".
// Measured on a real 949-card library, 26% of the cards that quoted anything quoted
// text their document does not contain. This is the deck-level view of that, and
// the button that recomputes it.
//
// Four states, not a pass rate: "checked and found" and "nothing could be checked"
// are different answers, and averaging them into one number is what let an
// unaudited deck read clean.

import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Badge, type BadgeVariant } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet, apiPost } from "@/lib/apiClient"

import { Disclosure } from "./Disclosure"

interface GroundingReport {
  scanned: number
  changed: number
  verified: number
  unsupported: number
  unverifiable: number
  unchecked: number
}

const STATES: { key: keyof GroundingReport; label: string; tone: BadgeVariant }[] = [
  { key: "verified", label: "quote found in the document", tone: "positive" },
  { key: "unsupported", label: "quote not in the document", tone: "caution" },
  { key: "unverifiable", label: "nothing to check against", tone: "neutral" },
  { key: "unchecked", label: "not checked yet", tone: "neutral" },
]

export function GroundingPanel({ documentId }: { documentId: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const qc = useQueryClient()

  const { data, isLoading, isError, refetch } = useQuery<GroundingReport, Error>({
    queryKey: ["grounding", documentId],
    queryFn: () => apiGet<GroundingReport>("/flashcards/grounding", { document_id: documentId }),
    staleTime: 60_000,
    enabled: isOpen,
  })

  const audit = useMutation({
    mutationFn: () => apiPost<GroundingReport>("/flashcards/grounding/audit", { document_id: documentId }),
    onSuccess: (report) => {
      qc.invalidateQueries({ queryKey: ["grounding", documentId] })
      qc.invalidateQueries({ queryKey: ["flashcards-search"] })
      toast.success(
        report.unsupported > 0
          ? `${report.unsupported} of ${report.scanned} cards quote text this document does not contain`
          : `Checked ${report.scanned} cards`,
      )
    },
    onError: () => toast.error("Could not check card sources"),
  })

  return (
    <Disclosure title="Source grounding" open={isOpen} onToggle={() => setIsOpen((v) => !v)}>
      {isLoading && <Skeleton className="h-8 w-2/3" />}

      {isError && (
        <Notice
          tone="negative"
          action={
            <Button size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          }
        >
          Could not load source grounding
        </Notice>
      )}

      {!isLoading && !isError && data && (
        <>
          <div className="flex flex-wrap gap-2">
            {STATES.map(({ key, label, tone }) => (
              <Badge key={key} variant={tone}>
                <span className="font-semibold tabular-nums">{data[key]}</span>
                {label}
              </Badge>
            ))}
          </div>
          <p className="text-caption text-ink-2">
            A card quotes the passage it was written from. Checking looks for that quote in this document -- no
            model is involved, and nothing is deleted.
          </p>
          <Button
            onClick={() => audit.mutate()}
            disabled={audit.isPending || data.scanned === 0}
            className="self-start"
          >
            {audit.isPending && <Loader2 className="animate-spin" />}
            {audit.isPending ? "Checking..." : "Check sources"}
          </Button>
        </>
      )}
    </Disclosure>
  )
}
