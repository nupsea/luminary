import { useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { AlertTriangle, Sparkles } from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { apiGet, apiPost, detailFromError } from "@/lib/apiClient"

interface Models {
  local: string[]
  frontier: string[]
}

const fetchModels = (): Promise<Models> => apiGet<Models>("/evals/models")

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultName: string
  defaultSourceFile: string
  onStarted: (label: string) => void
}

function ModelSelect({
  value,
  onChange,
  includeNone,
  allModels,
}: {
  value: string
  onChange: (v: string) => void
  includeNone?: boolean
  allModels: string[]
}) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      {includeNone && <option value="">None</option>}
      {allModels.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
      {value && !allModels.includes(value) && <option value={value}>{value}</option>}
    </Select>
  )
}

export function GenerateGoldenDialog({
  open,
  onOpenChange,
  defaultName,
  defaultSourceFile,
  onStarted,
}: Props) {
  const modelsQuery = useQuery({ queryKey: ["eval-models"], queryFn: fetchModels, enabled: open })
  const models = modelsQuery.data ?? { local: [], frontier: [] }
  const allModels = [...models.frontier, ...models.local]

  const [name, setName] = useState(defaultName)
  const [sourceFile, setSourceFile] = useState(defaultSourceFile)
  const [generator, setGenerator] = useState("openai/gpt-5.4")
  const [verify1, setVerify1] = useState("openai/gpt-5.1")
  const [verify2, setVerify2] = useState("ollama/qwen2.5:14b-instruct")
  const [target, setTarget] = useState(50)

  const mut = useMutation({
    mutationFn: async () => {
      const verify_models = [verify1, verify2].filter((m, i, a) => m && a.indexOf(m) === i)
      try {
        return await apiPost("/evals/golden/generate", {
          name,
          source_file: sourceFile,
          generator_model: generator,
          verify_models,
          target,
        })
      } catch (err) {
        throw detailFromError(err, "Failed to start generation")
      }
    },
    onSuccess: () => {
      onOpenChange(false)
      onStarted(`generating ${name} · ${generator.split("/").pop()}`)
      toast.success(`Generating golden "${name}" — this can take a few minutes`)
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Generation failed"),
  })

  const localVerifyDown =
    /^ollama\//.test(verify2) && models.local.length === 0 && !modelsQuery.isLoading
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate / replace golden</DialogTitle>
          <DialogDescription>
            One-time generation with cross-model verification. Reusing a name replaces it.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <label className="grid min-w-0 gap-1.5">
            <span className="lum-eyebrow">Dataset name</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="grid min-w-0 gap-1.5">
            <span className="lum-eyebrow">Source file (repo-relative)</span>
            <Input value={sourceFile} onChange={(e) => setSourceFile(e.target.value)} placeholder="DATA/books/…" />
          </label>
          <label className="grid min-w-0 gap-1.5">
            <span className="lum-eyebrow">Generator model</span>
            <ModelSelect value={generator} onChange={setGenerator} allModels={allModels} />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1.5">
              <span className="lum-eyebrow">Verifier 1</span>
              <ModelSelect value={verify1} onChange={setVerify1} includeNone allModels={allModels} />
            </label>
            <label className="grid min-w-0 gap-1.5">
              <span className="lum-eyebrow">Verifier 2</span>
              <ModelSelect value={verify2} onChange={setVerify2} includeNone allModels={allModels} />
            </label>
          </div>
          <label className="grid min-w-0 gap-1.5">
            <span className="lum-eyebrow">Target questions: {target}</span>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={target}
              onChange={(e) => setTarget(Number(e.target.value))}
              className="w-full accent-action"
            />
          </label>
          {localVerifyDown && (
            <Notice tone="caution">
              <span className="flex items-center gap-2">
                <AlertTriangle aria-hidden className="size-4 shrink-0" />
                No local models detected (Ollama down). A local verifier will reject everything —
                start Ollama or pick a frontier verifier.
              </span>
            </Notice>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="primary"
            size="md"
            disabled={mut.isPending || !name || !sourceFile}
            onClick={() => mut.mutate()}
          >
            <Sparkles aria-hidden />
            Generate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
