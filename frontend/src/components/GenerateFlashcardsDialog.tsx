/**
 * GenerateFlashcardsDialog -- generate flashcards from notes scoped by tag, note IDs, or collection.
 *
 * Props:
 *   open        — controls dialog visibility
 *   onClose     — called when dialog should close
 *   availableTags   — list of tag names from GET /notes/groups
 *
 * Scope: user selects EITHER a tag, specific notes, or a collection.
 * Generate button is disabled until a valid scope is chosen.
 * A 503 without a server message is shown as LOCAL_MODEL_DOWN.
 */

import { Search, X, Loader2, CheckSquare, Square, CreditCard, Tag as TagIcon, Folder } from "lucide-react"
import { useMemo, useState, useEffect } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button, IconButton } from "@/components/ui/button"
import { Eyebrow } from "@/components/ui/heading"
import { Input, Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { cn } from "@/lib/utils"
import { useQuery } from "@tanstack/react-query"

import { ApiError, apiGet, apiPost } from "@/lib/apiClient"
import { flattenCollectionTree } from "@/lib/collectionUtils"
import type { CollectionTreeItem } from "@/lib/collectionUtils"
import type { components } from "@/types/api"
import { LOCAL_MODEL_DOWN } from "@/lib/engineModes"

function StepLabel({ children }: { children: React.ReactNode }) {
  return <span className="text-body font-semibold text-ink-1">{children}</span>
}

interface NoteStub {
  id: string
  content: string
}

type NoteFlashcardItem = components["schemas"]["NoteFlashcardItem"]

// Local-only: the /collections/{id}/flashcards/generate endpoint
// returns a `dict` (no Pydantic response_model) so no generated alias
// exists; match the runtime payload here.
interface CollectionGenerateResponse {
  created: number
  skipped: number
  deck: string
}

interface GenerateFlashcardsDialogProps {
  open: boolean
  onClose: () => void
  availableTags: string[]
  /** when provided, pre-selects these note IDs and switches to 'notes' mode on open */
  initialNoteIds?: string[]
}

async function fetchNoteStubs(): Promise<NoteStub[]> {
  try {
    const notes = await apiGet<{ id: string; content: string }[]>("/notes")
    return notes.map((n) => ({ id: n.id, content: n.content.slice(0, 150) }))
  } catch {
    return []
  }
}

async function fetchCollectionTree(): Promise<CollectionTreeItem[]> {
  try {
    return await apiGet<CollectionTreeItem[]>("/collections/tree")
  } catch {
    throw new Error("Failed to load collections")
  }
}

async function fetchCollectionPreview(
  collectionId: string,
): Promise<{ total_notes: number; already_covered: number }> {
  try {
    return await apiGet<{ total_notes: number; already_covered: number }>(
      "/notes/flashcards/generate/preview",
      { collection_id: collectionId },
    )
  } catch {
    throw new Error("Preview failed")
  }
}

function asGenerationError(err: unknown, fallback: string): never {
  if (err instanceof ApiError) {
    try {
      const body = JSON.parse(err.body) as { detail?: string }
      if (body.detail) throw new Error(body.detail)
    } catch (e) {
      if (e instanceof Error && !e.message.startsWith("Unexpected")) throw e
    }
    if (err.status === 503) {
      throw new Error(LOCAL_MODEL_DOWN)
    }
    throw new Error(`HTTP ${err.status}`)
  }
  throw err instanceof Error ? err : new Error(fallback)
}

async function generateNoteFlashcards(
  tag: string | null,
  noteIds: string[] | null,
  count: number,
  difficulty: "easy" | "medium" | "hard",
): Promise<NoteFlashcardItem[]> {
  try {
    return await apiPost<NoteFlashcardItem[]>("/notes/flashcards/generate", {
      tag: tag || null,
      note_ids: noteIds?.length ? noteIds : null,
      count,
      difficulty,
    })
  } catch (err) {
    asGenerationError(err, "Failed to generate flashcards")
  }
}

async function generateCollectionFlashcards(
  collectionId: string,
  count: number,
  difficulty: "easy" | "medium" | "hard",
  forceRegenerate: boolean,
): Promise<CollectionGenerateResponse> {
  try {
    return await apiPost<CollectionGenerateResponse>(
      "/notes/flashcards/generate",
      {
        collection_id: collectionId,
        count,
        difficulty,
        force_regenerate: forceRegenerate,
      },
    )
  } catch (err) {
    asGenerationError(err, "Failed to generate collection flashcards")
  }
}

export function GenerateFlashcardsDialog({
  open,
  onClose,
  availableTags,
  initialNoteIds,
}: GenerateFlashcardsDialogProps) {
  const [mode, setMode] = useState<"tag" | "notes" | "collection">("tag")
  const [selectedTag, setSelectedTag] = useState<string>("")
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([])
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>("")
  const [availableNotes, setAvailableNotes] = useState<NoteStub[]>([])
  const [noteSearch, setNoteSearch] = useState("")
  const [count, setCount] = useState(5)
  const [difficulty, setDifficulty] = useState<"easy" | "medium" | "hard">("medium")
  const [isGenerating, setIsGenerating] = useState(false)
  const [generatedCards, setGeneratedCards] = useState<NoteFlashcardItem[]>([])
  const [collectionResult, setCollectionResult] = useState<CollectionGenerateResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // Fetch notes when dialog opens; pre-select initialNoteIds when provided.
  // Keyed on the ids as a string, not the array: this effect sets state, so a
  // caller passing a fresh literal (`initialNoteIds={[id]}`) would re-run it on
  // every render and never settle.
  const initialKey = (initialNoteIds ?? []).join(",")
  useEffect(() => {
    if (!open) return
    void fetchNoteStubs().then(setAvailableNotes)
    if (initialKey) {
      setMode("notes")
      setSelectedNoteIds(initialKey.split(","))
    }
  }, [open, initialKey])

  const { data: collectionTree } = useQuery({
    queryKey: ["collections-tree"],
    queryFn: fetchCollectionTree,
    staleTime: 30_000,
    enabled: open && mode === "collection",
  })

  const { data: collectionPreview } = useQuery({
    queryKey: ["collection-flashcard-preview", selectedCollectionId],
    queryFn: () => fetchCollectionPreview(selectedCollectionId),
    staleTime: 0,
    enabled: !!selectedCollectionId && mode === "collection",
  })

  const flatCollections = useMemo(
    () => (collectionTree ? flattenCollectionTree(collectionTree) : []),
    [collectionTree],
  )

  const filteredNotes = useMemo(() => {
    if (!noteSearch.trim()) return availableNotes
    const q = noteSearch.toLowerCase()
    return availableNotes.filter((n) => n.content.toLowerCase().includes(q))
  }, [availableNotes, noteSearch])

  const canGenerate =
    (mode === "tag" && !!selectedTag) ||
    (mode === "notes" && selectedNoteIds.length > 0) ||
    (mode === "collection" && !!selectedCollectionId)

  function toggleNoteId(id: string) {
    setSelectedNoteIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  function handleSelectAll() {
    const allVisibleIds = filteredNotes.map((n) => n.id)
    setSelectedNoteIds((prev) => Array.from(new Set([...prev, ...allVisibleIds])))
  }

  function handleClearAll() {
    if (noteSearch) {
      const allVisibleIds = filteredNotes.map((n) => n.id)
      setSelectedNoteIds((prev) => prev.filter((id) => !allVisibleIds.includes(id)))
    } else {
      setSelectedNoteIds([])
    }
  }

  async function handleGenerate() {
    setIsGenerating(true)
    setError(null)
    setSuccess(false)
    try {
      if (mode === "collection") {
        const result = await generateCollectionFlashcards(
          selectedCollectionId,
          count,
          difficulty,
          false,
        )
        setCollectionResult(result)
        setGeneratedCards([])
        setSuccess(true)
      } else {
        const cards = await generateNoteFlashcards(
          mode === "tag" ? selectedTag : null,
          mode === "notes" ? selectedNoteIds : null,
          count,
          difficulty,
        )
        setGeneratedCards(cards)
        setCollectionResult(null)
        setSuccess(true)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Generation failed")
    } finally {
      setIsGenerating(false)
    }
  }

  function handleClose() {
    setSelectedTag("")
    setSelectedNoteIds([])
    setSelectedCollectionId("")
    setNoteSearch("")
    setCount(5)
    setDifficulty("medium")
    setError(null)
    setSuccess(false)
    setGeneratedCards([])
    setCollectionResult(null)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) handleClose() }}>
      <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="p-6 pb-2">
          <DialogTitle>Generate Flashcards</DialogTitle>
          <DialogDescription>Create flashcards from your notes using AI.</DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 max-sm:px-4">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <StepLabel>1. Choose scope</StepLabel>
              <SegmentedControl
                label="Scope"
                value={mode}
                onChange={setMode}
                className="w-full"
                options={[
                  { value: "tag", label: <><TagIcon className="max-sm:hidden" />By Tag</> },
                  { value: "notes", label: <><CreditCard className="max-sm:hidden" />Notes</> },
                  { value: "collection", label: <><Folder className="max-sm:hidden" />Collection</> },
                ]}
              />
            </div>

            {mode === "tag" ? (
              <label className="flex flex-col gap-2">
                <StepLabel>2. Select a tag</StepLabel>
                <Select value={selectedTag} onChange={(e) => setSelectedTag(e.target.value)} className="w-full">
                  <option value="">-- Choose a tag --</option>
                  {availableTags.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </Select>
                <span className="text-caption text-ink-2">All notes with this tag will be used.</span>
              </label>
            ) : mode === "notes" ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <StepLabel>2. Select notes</StepLabel>
                  <span className="text-caption font-medium text-ink-2">{selectedNoteIds.length} selected</span>
                </div>

                <div className="flex flex-col gap-2 rounded-lg border border-hairline bg-sunken p-3">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-2" />
                    <Input
                      type="text"
                      aria-label="Search notes"
                      placeholder="Search notes..."
                      value={noteSearch}
                      onChange={(e) => setNoteSearch(e.target.value)}
                      className="w-full pl-9 pr-9"
                    />
                    {noteSearch && (
                      <IconButton
                        label="Clear search"
                        tooltip={false}
                        onClick={() => setNoteSearch("")}
                        className="absolute right-0.5 top-1/2 -translate-y-1/2"
                      >
                        <X />
                      </IconButton>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button onClick={handleSelectAll}>
                      <CheckSquare />
                      Select {noteSearch ? "visible" : "all"}
                    </Button>
                    <Button onClick={handleClearAll}>
                      <Square />
                      Clear {noteSearch ? "visible" : "all"}
                    </Button>
                  </div>

                  <div className="mt-1 max-h-60 overflow-y-auto rounded-md border border-hairline bg-raised">
                    {filteredNotes.length > 0 ? (
                      filteredNotes.map((note) => (
                        <label
                          key={note.id}
                          className={cn(
                            "flex cursor-pointer items-start gap-3 px-3 py-2.5 text-body transition-colors hover:bg-hover",
                            selectedNoteIds.includes(note.id) && "bg-hover",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={selectedNoteIds.includes(note.id)}
                            onChange={() => toggleNoteId(note.id)}
                            className="mt-0.5 h-4 w-4 accent-action"
                          />
                          <span className="line-clamp-3 leading-relaxed text-ink-1">{note.content}</span>
                        </label>
                      ))
                    ) : (
                      <div className="py-8 text-center text-body text-ink-2">
                        {availableNotes.length === 0 ? "No notes found." : "No matching notes."}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <StepLabel>2. Select a collection</StepLabel>
                <div className="max-h-48 overflow-y-auto rounded-md border border-hairline bg-raised" role="radiogroup" aria-label="Collection">
                  {flatCollections.length > 0 ? (
                    flatCollections.map((coll) => (
                      <Button
                        key={coll.id}
                        variant="ghost"
                        role="radio"
                        aria-checked={selectedCollectionId === coll.id}
                        onClick={() => setSelectedCollectionId(coll.id)}
                        className={cn(
                          "h-auto w-full justify-start rounded-none px-3 py-2 text-left text-body font-normal text-ink-1",
                          selectedCollectionId === coll.id && "bg-hover font-medium",
                        )}
                      >
                        <Folder className="text-ink-2" />
                        <span className="truncate">{coll.name}</span>
                        <span className="ml-auto text-caption text-ink-2">{coll.note_count} notes</span>
                      </Button>
                    ))
                  ) : (
                    <div className="py-8 text-center text-body text-ink-2">No collections found.</div>
                  )}
                </div>
                {selectedCollectionId && collectionPreview && (
                  <p className="text-caption text-ink-2">
                    {collectionPreview.total_notes} notes, {collectionPreview.already_covered} already covered
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col gap-4 border-t border-hairline pt-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <StepLabel>3. Difficulty & Count</StepLabel>
                  <p className="text-caption text-ink-2">Adjust generation settings.</p>
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    aria-label="Difficulty"
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as "easy" | "medium" | "hard")}
                    className="w-28"
                  >
                    <option value="easy">Easy</option>
                    <option value="medium">Medium</option>
                    <option value="hard">Hard</option>
                  </Select>
                  <Input
                    type="number"
                    aria-label="Card count"
                    min={1}
                    max={20}
                    value={count}
                    onChange={(e) => setCount(Math.max(1, Math.min(20, Number(e.target.value))))}
                    className="w-16 text-center"
                  />
                </div>
              </div>

              <Button
                variant="primary"
                size="md"
                onClick={() => { void handleGenerate() }}
                disabled={!canGenerate || isGenerating}
                className="self-center px-8"
              >
                {isGenerating && <Loader2 className="animate-spin" />}
                {isGenerating ? "Generating..." : "Generate Cards"}
              </Button>
            </div>

            {error && <Notice tone="negative">{error}</Notice>}

            {success && collectionResult && (
              <Notice tone="positive">
                <p className="font-semibold">Deck &quot;{collectionResult.deck}&quot; updated</p>
                <p>
                  {collectionResult.created} created, {collectionResult.skipped} skipped (already covered)
                </p>
              </Notice>
            )}

            {success && generatedCards.length > 0 && (
              <div className="flex flex-col gap-4 border-t border-hairline pt-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-h3 font-semibold text-ink-1">Generated Flashcards</h3>
                  <Badge variant="positive">{generatedCards.length} Cards</Badge>
                </div>
                <div className="flex flex-col gap-3">
                  {generatedCards.map((card, idx) => (
                    <div key={card.id || idx} className="rounded-lg border border-hairline bg-raised p-4">
                      <Eyebrow className="mb-2">Question</Eyebrow>
                      <p className="mb-3 text-body font-medium text-ink-1">{card.question}</p>
                      <div className="border-t border-hairline pt-3">
                        <Eyebrow className="mb-2">Answer</Eyebrow>
                        <p className="text-body text-ink-1">{card.answer}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Not "broaden your selection": the selection is never the cause.
                A card is dropped when its answer does not quote the note, and
                that varies run to run on identical input -- so retrying the
                same scope is the action that works. */}
            {success && !collectionResult && generatedCards.length === 0 && (
              <Notice
                action={
                  <Button size="sm" onClick={() => void handleGenerate()} disabled={isGenerating || !canGenerate}>
                    {isGenerating && <Loader2 className="animate-spin" />}
                    Try again
                  </Button>
                }
              >
                The model didn&apos;t produce a card that quotes these notes. This varies between runs — generating
                again on the same notes usually works.
              </Notice>
            )}
          </div>
        </div>

        <DialogFooter className="border-t border-hairline p-4">
          <Button onClick={handleClose}>{success ? "Done" : "Cancel"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
