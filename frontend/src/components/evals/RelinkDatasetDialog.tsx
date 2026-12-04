import { useState } from "react"
import { AlertTriangle } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { EvalEmpty } from "./EvalStates"
import type { DocumentOption, GoldenDataset } from "./types"

interface RelinkDatasetDialogProps {
  open: boolean
  dataset: GoldenDataset | null
  documents: DocumentOption[]
  submitting: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (payload: { document_id: string }) => void
}

// Repair dialog for a generated dataset whose pinned source document was
// deleted (all its runs score 0% because scoped retrieval finds nothing).
export function RelinkDatasetDialog({
  open,
  dataset,
  documents,
  submitting,
  onOpenChange,
  onSubmit,
}: RelinkDatasetDialogProps) {
  const [documentId, setDocumentId] = useState("")
  if (!dataset) return null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <AlertTriangle aria-hidden className="size-4 text-caution-fg" />
              Re-link {dataset.name}
            </span>
          </DialogTitle>
          <DialogDescription>
            The document this dataset was generated from was deleted from the library, so every
            eval run scores 0%. Pick the re-ingested document to point the questions at. Scores
            will only be meaningful if the new document has the same content.
          </DialogDescription>
        </DialogHeader>

        {documents.length === 0 ? (
          <EvalEmpty>No completed documents in the library — ingest the document again, then re-link.</EvalEmpty>
        ) : (
          <label className="grid min-w-0 gap-1.5">
            <span className="text-ui font-medium text-ink-1">Live document</span>
            <Select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
              <option value="">Select a document…</option>
              {documents.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.title}
                </option>
              ))}
            </Select>
          </label>
        )}

        <DialogFooter>
          <Button size="md" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={!documentId || submitting}
            onClick={() => onSubmit({ document_id: documentId })}
          >
            Re-link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
