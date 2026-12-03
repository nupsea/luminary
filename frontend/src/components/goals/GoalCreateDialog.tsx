import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input, Select, Textarea } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { GoalField as Field } from "./GoalField"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  type CreateGoalArgs,
  type GoalType,
  type TargetUnit,
  createGoal,
} from "@/lib/goalsApi"
import { defaultTargetUnitForGoalType, GOAL_TYPE_LABEL, TARGET_UNITS, parseTarget } from "./goalTypeMeta"
import { apiGet } from "@/lib/apiClient"

interface DocItem {
  id: string
  title: string
}

interface DeckOption {
  id: string
  name: string
}

interface CollectionOption {
  id: string
  name: string
}

async function fetchDocs(): Promise<DocItem[]> {
  try {
    const data = await apiGet<{ items: DocItem[] }>("/documents", {
      sort: "newest",
      page: 1,
      page_size: 100,
    })
    return data.items ?? []
  } catch {
    return []
  }
}

async function fetchDecks(): Promise<DeckOption[]> {
  // Decks come from /flashcards/decks; the deck name doubles as its id.
  try {
    const data = await apiGet<Array<{ deck: string }>>("/flashcards/decks")
    const seen = new Set<string>()
    const out: DeckOption[] = []
    for (const d of data) {
      if (!d.deck || seen.has(d.deck)) continue
      seen.add(d.deck)
      out.push({ id: d.deck, name: d.deck })
    }
    return out
  } catch {
    return []
  }
}

async function fetchCollections(): Promise<CollectionOption[]> {
  try {
    const tree = await apiGet<Array<{
      id: string
      name: string
      children?: unknown[]
    }>>("/collections/tree")
    const out: CollectionOption[] = []
    const walk = (items: typeof tree) => {
      for (const it of items) {
        out.push({ id: it.id, name: it.name })
        if (Array.isArray(it.children) && it.children.length > 0) {
          walk(it.children as typeof tree)
        }
      }
    }
    walk(tree)
    return out
  } catch {
    return []
  }
}

const GOAL_TYPES: GoalType[] = ["studying", "read", "recall", "write", "explore"]

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function GoalCreateDialog({ open, onOpenChange }: Props) {
  const qc = useQueryClient()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [goalType, setGoalType] = useState<GoalType>("studying")
  const [targetValue, setTargetValue] = useState<string>("")
  const [targetUnit, setTargetUnit] = useState<TargetUnit>(
    defaultTargetUnitForGoalType("studying"),
  )
  const [documentId, setDocumentId] = useState<string>("")
  const [deckId, setDeckId] = useState<string>("")
  const [collectionId, setCollectionId] = useState<string>("")
  const [error, setError] = useState<string | null>(null)

  const docsQuery = useQuery<DocItem[]>({
    queryKey: ["docs-for-goal"],
    queryFn: fetchDocs,
    staleTime: 60_000,
    enabled: open,
  })
  const decksQuery = useQuery<DeckOption[]>({
    queryKey: ["decks-for-goal"],
    queryFn: fetchDecks,
    staleTime: 60_000,
    enabled: open,
  })
  const collectionsQuery = useQuery<CollectionOption[]>({
    queryKey: ["collections-for-goal"],
    queryFn: fetchCollections,
    staleTime: 60_000,
    enabled: open,
  })

  // Reset form when dialog reopens.
  useEffect(() => {
    if (open) {
      setTitle("")
      setDescription("")
      setGoalType("studying")
      setTargetValue("")
      setTargetUnit(defaultTargetUnitForGoalType("studying"))
      setDocumentId("")
      setDeckId("")
      setCollectionId("")
      setError(null)
    }
  }, [open])

  // A type change resets the unit to that type's default, even one the user picked.
  useEffect(() => {
    setTargetUnit(defaultTargetUnitForGoalType(goalType))
  }, [goalType])

  const createMutation = useMutation({
    mutationFn: (args: CreateGoalArgs) => createGoal(args),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["goals"] })
      onOpenChange(false)
    },
    onError: (err: Error) =>
      setError(err.message || "Could not create goal"),
  })

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError("Title is required")
      return
    }
    const target = parseTarget(targetValue)
    if ("error" in target) {
      setError(target.error)
      return
    }
    createMutation.mutate({
      title: cleanTitle,
      description: description.trim() || null,
      goal_type: goalType,
      target_value: target.value,
      target_unit: target.value !== null ? targetUnit : null,
      document_id: documentId || null,
      deck_id: deckId || null,
      collection_id: collectionId || null,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Seven fields outgrow a phone screen: the dialog scrolls instead of clipping its buttons. */}
      <DialogContent className="max-h-dvh overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New goal</DialogTitle>
          <DialogDescription>Set a learning goal and track progress toward it.</DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Description" optional>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Type">
              <Select value={goalType} onChange={(e) => setGoalType(e.target.value as GoalType)}>
                {GOAL_TYPES.map((t) => (
                  <option key={t} value={t}>{GOAL_TYPE_LABEL[t]}</option>
                ))}
              </Select>
            </Field>
            <Field label="Unit">
              <Select value={targetUnit} onChange={(e) => setTargetUnit(e.target.value as TargetUnit)}>
                {TARGET_UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </Select>
            </Field>
          </div>

          <Field label="Target" optional>
            <Input type="number" min={1} value={targetValue} onChange={(e) => setTargetValue(e.target.value)} />
          </Field>

          <Field label="Document" optional>
            <Select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
              <option value="">None</option>
              {(docsQuery.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </Select>
          </Field>
          <Field label="Deck" optional>
            <Select value={deckId} onChange={(e) => setDeckId(e.target.value)}>
              <option value="">None</option>
              {(decksQuery.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Collection" optional>
            <Select value={collectionId} onChange={(e) => setCollectionId(e.target.value)}>
              <option value="">None</option>
              {(collectionsQuery.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </Field>

          {error && <Notice tone="negative">{error}</Notice>}

          <DialogFooter className="gap-2">
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={createMutation.isPending}>
              {createMutation.isPending ? "Creating..." : "Create goal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
