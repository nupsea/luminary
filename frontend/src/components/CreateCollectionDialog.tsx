/**
 * CreateCollectionDialog -- dialog for creating or editing a collection.
 *
 * Fields: name (required), description, 8-swatch color picker, parent select
 * (top-level collections only -- max 2-level nesting).
 *
 * The parent select is create-only: the update endpoint takes no parent.
 */

import { useId, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button, IconButton } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { apiGet, apiPost, apiPut } from "@/lib/apiClient"
import type { CollectionTreeItem } from "@/lib/collectionUtils"
import { normalizeCollectionName } from "@/lib/tagUtils"

// Stored on the collection and shown in both themes, so these are data, not theme tokens.
const COLLECTION_COLORS: { hex: string; name: string }[] = [
  { hex: "#6366F1", name: "Indigo" },
  { hex: "#8B5CF6", name: "Violet" },
  { hex: "#EC4899", name: "Pink" },
  { hex: "#EF4444", name: "Red" },
  { hex: "#F59E0B", name: "Amber" },
  { hex: "#10B981", name: "Emerald" },
  { hex: "#3B82F6", name: "Blue" },
  { hex: "#6B7280", name: "Gray" },
]

const FIELD = "rounded-md border border-hairline bg-raised px-3 py-1.5 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
const LABEL = "text-caption font-medium text-ink-1"

async function fetchCollectionTree(): Promise<CollectionTreeItem[]> {
  try {
    return await apiGet<CollectionTreeItem[]>("/collections/tree")
  } catch {
    return []
  }
}

export interface CreatedCollection {
  id: string
  name: string
}

const createCollection = (payload: {
  name: string
  description: string | null
  color: string
  parent_collection_id: string | null
}): Promise<CreatedCollection> => apiPost("/collections", payload)

const updateCollection = (
  id: string,
  payload: { name: string; description: string | null; color: string },
): Promise<CreatedCollection> => apiPut(`/collections/${id}`, payload)

interface FormEdits {
  name?: string
  description?: string
  color?: string
  parentId?: string
}

/** An existing collection to edit. Omit to create a new one. */
export interface EditableCollection {
  id: string
  name: string
  description?: string | null
  color: string
}

interface CreateCollectionDialogProps {
  open: boolean
  onClose: () => void
  collection?: EditableCollection | null
  defaultName?: string
  onSaved?: (collection: CreatedCollection) => void
}

export function CreateCollectionDialog({
  open,
  onClose,
  collection = null,
  defaultName = "",
  onSaved,
}: CreateCollectionDialogProps) {
  const isEdit = collection !== null
  const [edits, setEdits] = useState<FormEdits>({})
  const qc = useQueryClient()

  // /collections/tree carries no description; edit mode needs the full row.
  const { data: detail } = useQuery({
    queryKey: ["collection-detail", collection?.id],
    queryFn: () => apiGet<EditableCollection>(`/collections/${collection?.id}`),
    enabled: open && isEdit,
    staleTime: 30_000,
  })

  const source = detail ?? collection
  const name = edits.name ?? source?.name ?? defaultName
  const description = edits.description ?? source?.description ?? ""
  const color = edits.color ?? source?.color ?? COLLECTION_COLORS[0].hex
  const fieldId = useId()
  const parentId = edits.parentId ?? ""

  const setName = (v: string) => setEdits((e) => ({ ...e, name: v }))
  const setDescription = (v: string) => setEdits((e) => ({ ...e, description: v }))
  const setColor = (v: string) => setEdits((e) => ({ ...e, color: v }))
  const setParentId = (v: string) => setEdits((e) => ({ ...e, parentId: v }))

  const { data: tree = [] } = useQuery({
    queryKey: ["collections-tree"],
    queryFn: fetchCollectionTree,
    staleTime: 30_000,
    enabled: open,
  })

  // Only top-level collections are valid parents (2-level nesting max).
  const topLevelCollections = tree

  const normalizedName = normalizeCollectionName(name)

  const createMut = useMutation({
    mutationFn: () =>
      isEdit
        ? updateCollection(collection.id, {
            name: normalizedName,
            description: description.trim() || null,
            color,
          })
        : createCollection({
            name: normalizedName,
            description: description.trim() || null,
            color,
            parent_collection_id: parentId || null,
          }),
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: ["collections-tree"] })
      void qc.invalidateQueries({ queryKey: ["collection-detail"] })
      onSaved?.(saved)
      handleClose()
    },
  })

  function handleClose() {
    setEdits({})
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Collection" : "New Collection"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Rename this collection or change its colour and description."
              : "Group documents and notes under a named collection."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {/* Name */}
          <div className="flex flex-col gap-1">
            <label htmlFor={`${fieldId}-name`} className={LABEL}>Name *</label>
            <input
              id={`${fieldId}-name`}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Collection name"
              className={FIELD}
            />
            {name.trim() && normalizedName !== name.trim() && (
              <span className="text-caption text-ink-3">{normalizedName}</span>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={`${fieldId}-desc`} className={LABEL}>Description</label>
            <textarea
              id={`${fieldId}-desc`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description"
              rows={2}
              className={cn(FIELD, "resize-none")}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span id={`${fieldId}-color`} className={LABEL}>Color</span>
            <div role="group" aria-labelledby={`${fieldId}-color`} className="flex gap-2">
              {COLLECTION_COLORS.map((c) => (
                <IconButton
                  key={c.hex}
                  label={c.name}
                  aria-pressed={color === c.hex}
                  onClick={() => setColor(c.hex)}
                  className={cn(
                    "size-5 rounded-sm hover:opacity-90",
                    color === c.hex && "ring-2 ring-focus ring-offset-1 ring-offset-raised",
                  )}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </div>

          {/* Parent select -- create only; the update endpoint takes no parent. */}
          {!isEdit && (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${fieldId}-parent`} className={LABEL}>Parent collection</label>
              <select
                id={`${fieldId}-parent`}
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className={FIELD}
              >
                <option value="">None (top-level)</option>
                {topLevelCollections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {createMut.isError && (
            <p role="alert" className="text-caption text-negative-fg">
              Failed to {isEdit ? "update" : "create"} collection. Please try again.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button onClick={handleClose}>Cancel</Button>
          <Button variant="primary" onClick={() => createMut.mutate()} disabled={!normalizedName || createMut.isPending}>
            {isEdit ? "Save" : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
