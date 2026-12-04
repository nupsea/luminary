import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, Plus } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { apiGet } from "@/lib/apiClient"
import type { DatasetSize, DocumentOption } from "./types"

// Preset buttons map to a question_count, not a size tier.
const PRESETS = [
  { label: "10", count: 10 },
  { label: "30", count: 30 },
  { label: "50", count: 50 },
  { label: "100", count: 100 },
]

// Static fallback when GET /evals/models is unavailable. The live list is
// preferred — it reflects the configured API keys and pulled Ollama models.
const FALLBACK_MODEL_OPTIONS = [
  "openai/gpt-5.4",
  "openai/gpt-5.1",
  "openai/gpt-4.1",
  "openai/gpt-4o-mini",
  "ollama/qwen3.5:4b",
  "ollama/qwen2.5:14b-instruct",
]

const fetchModels = () => apiGet<{ local: string[]; frontier: string[] }>("/evals/models")

interface GenerateDatasetDialogProps {
  open: boolean
  documents: DocumentOption[]
  loadingDocuments: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (payload: {
    name: string
    size: DatasetSize
    document_ids: string[]
    generator_model?: string
    question_count?: number
  }) => void
  submitting: boolean
}

export function GenerateDatasetDialog({
  open,
  documents,
  loadingDocuments,
  onOpenChange,
  onSubmit,
  submitting,
}: GenerateDatasetDialogProps) {
  const [name, setName] = useState("")
  const [questionCount, setQuestionCount] = useState<number>(30)
  const [documentIds, setDocumentIds] = useState<string[]>([])
  const modelsQuery = useQuery({
    queryKey: ["eval-models"],
    queryFn: fetchModels,
    enabled: open,
    staleTime: 60_000,
  })
  const fetched = modelsQuery.data
  const modelOptions =
    fetched && fetched.frontier.length + fetched.local.length > 0
      ? [...fetched.frontier, ...fetched.local]
      : FALLBACK_MODEL_OPTIONS
  const [model, setModel] = useState("")
  const effectiveModel = model || modelOptions[0]
  const external = /^(openai|anthropic|gemini)\//.test(effectiveModel)

  function handleSubmit() {
    onSubmit({
      name: name.trim(),
      size: "small",
      document_ids: documentIds,
      generator_model: effectiveModel,
      question_count: questionCount,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Generate dataset</DialogTitle>
          <DialogDescription>
            Create grounded golden Q&amp;A pairs from ingested documents for eval baselines.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <label className="grid min-w-0 gap-1.5">
            <span className="text-ui font-medium text-ink-1">Name</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </label>

          <div className="grid gap-1.5">
            <div className="text-ui font-medium text-ink-1">
              Questions <span className="font-normal text-ink-2">— total across all selected documents</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {PRESETS.map((p) => (
                <Chip key={p.count} selected={questionCount === p.count} onClick={() => setQuestionCount(p.count)}>
                  {p.label}
                </Chip>
              ))}
              <Input
                type="number"
                min={1}
                max={500}
                aria-label="Question count"
                className="h-8 w-20"
                value={questionCount}
                onChange={(event) => {
                  const v = parseInt(event.target.value, 10)
                  if (!isNaN(v) && v >= 1 && v <= 500) setQuestionCount(v)
                }}
              />
            </div>
          </div>

          <label className="grid min-w-0 gap-1.5">
            <span className="text-ui font-medium text-ink-1">Generator model</span>
            <Select value={effectiveModel} onChange={(event) => setModel(event.target.value)}>
              {modelOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          </label>
          {external && (
            <Notice tone="caution">
              <span className="flex items-center gap-2">
                <AlertTriangle aria-hidden className="size-4 shrink-0" />
                This will send document chunks to an external API.
              </span>
            </Notice>
          )}

          <div className="grid gap-1.5">
            <div className="text-ui font-medium text-ink-1">Documents</div>
            <div className="max-h-56 overflow-auto rounded-md border border-hairline">
              {loadingDocuments ? (
                <div className="p-3 text-ui text-ink-2">Loading documents...</div>
              ) : documents.length === 0 ? (
                <div className="p-3 text-ui text-ink-2">No ingested documents yet. Ingest a document first.</div>
              ) : (
                documents.map((doc) => (
                  <label
                    key={doc.id}
                    className="flex cursor-pointer items-center gap-2 border-b border-hairline px-3 py-2 text-ui last:border-b-0 hover:bg-hover"
                  >
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-action"
                      checked={documentIds.includes(doc.id)}
                      onChange={(event) => {
                        setDocumentIds((current) =>
                          event.target.checked
                            ? [...current, doc.id]
                            : current.filter((id) => id !== doc.id),
                        )
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate text-ink-1">{doc.title}</span>
                    <span className="text-caption text-ink-2">{doc.kind}</span>
                  </label>
                ))
              )}
            </div>
            {documentIds.length > 0 && (
              <div className="text-caption text-ink-2">
                {documentIds.length} doc{documentIds.length !== 1 ? "s" : ""} selected — up to {questionCount} questions total will be generated
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="primary"
            size="md"
            disabled={submitting || !name.trim() || documentIds.length === 0}
            onClick={handleSubmit}
          >
            <Plus aria-hidden />
            Generate {questionCount} questions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
