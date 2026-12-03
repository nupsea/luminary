/**
 * CollectionTree -- collapsible 2-level collection tree for the Notes sidebar.
 *
 * Data: GET /collections/tree -> list[CollectionTreeItem]
 * Each item: colored square dot, chevron (if children), name, note_count pill.
 *
 * Interactions:
 *   Click item     -> setActiveCollectionId in useAppStore
 *   Double-click   -> inline rename input; PUT /collections/{id} on Enter/blur
 *   Pencil icon    -> inline rename input
 *   Trash icon     -> confirm Dialog; DELETE /collections/{id} on confirm
 *   Drag-over/drop -> fires POST /collections/{id}/notes via onDrop prop
 *
 * States: loading (3 skeleton lines), empty (placeholder), error (retry).
 */

import { ChevronDown, ChevronRight, Download, Pencil, Settings, Trash2 } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { apiDelete, apiFetch, apiGet, apiPost, apiPut } from "@/lib/apiClient"
import { useAppStore } from "@/store"
import type { CollectionTreeItem } from "@/lib/collectionUtils"
import { NOTE_DRAG_MIME } from "@/lib/collectionUtils"
import { CollectionHealthPanel } from "@/components/CollectionHealthPanel"

// Re-export for consumers that only need the type.
export type { CollectionTreeItem }

export type CollectionTreeContains = "document" | "note"
export type CollectionMemberType = "document" | "note"

const MEMBER_LIST_QUERY: Record<CollectionMemberType, string> = {
  note: "notes",
  document: "documents",
}

const fetchCollectionTree = (
  contains?: CollectionTreeContains,
): Promise<CollectionTreeItem[]> =>
  apiGet<CollectionTreeItem[]>("/collections/tree", contains ? { contains } : undefined)

const renameCollection = (id: string, name: string): Promise<void> =>
  apiPut(`/collections/${id}`, { name })

const deleteCollection = (id: string): Promise<void> =>
  apiDelete(`/collections/${id}`)

const addMemberToCollection = (
  collectionId: string,
  memberId: string,
  memberType: CollectionMemberType,
): Promise<void> =>
  apiPost(`/collections/${collectionId}/members`, {
    member_ids: [memberId],
    member_type: memberType,
  })

const ROW_ICON = "size-5 text-ink-3 [&_svg]:size-3"
const COUNT_PILL = "rounded-full px-1.5 py-0.5 text-eyebrow font-medium tracking-normal"
const MENU_ITEM = "h-7 w-full justify-start px-2 text-caption font-normal"

// Single tree item row

interface CollectionTreeItemRowProps {
  item: CollectionTreeItem
  depth: number
  isExpanded: boolean
  onToggleExpand: () => void
  isActive: boolean
  onSelect: () => void
  memberType: CollectionMemberType
  dragMime: string
  onDeleted: () => void
}

function CollectionTreeItemRow({
  item,
  depth,
  isExpanded,
  onToggleExpand,
  isActive,
  onSelect,
  memberType,
  dragMime,
  onDeleted,
}: CollectionTreeItemRowProps) {
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(item.name)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [healthOpen, setHealthOpen] = useState(false)
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [exportLoading, setExportLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const qc = useQueryClient()
  const listQueryKey = MEMBER_LIST_QUERY[memberType]

  const renameMut = useMutation({
    mutationFn: (name: string) => renameCollection(item.id, name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["collections-tree"] })
      setRenaming(false)
    },
    onError: () => setRenaming(false),
  })

  const deleteMut = useMutation({
    mutationFn: () => deleteCollection(item.id),
    onSuccess: () => {
      onDeleted()
      void qc.invalidateQueries({ queryKey: ["collections-tree"] })
      void qc.invalidateQueries({ queryKey: [listQueryKey] })
      setConfirmDelete(false)
    },
  })

  const dropMut = useMutation({
    mutationFn: (memberId: string) => addMemberToCollection(item.id, memberId, memberType),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [listQueryKey] })
      void qc.invalidateQueries({ queryKey: ["collections-tree"] })
      toast.success("Added to collection")
    },
    onError: () => toast.error("Could not add to collection"),
  })

  function commitRename() {
    const trimmed = renameValue.trim()
    if (trimmed && trimmed !== item.name) {
      renameMut.mutate(trimmed)
    } else {
      setRenaming(false)
    }
  }

  function startRename() {
    setRenameValue(item.name)
    setRenaming(true)
    setTimeout(() => inputRef.current?.focus(), 0)
  }

  async function handleExport(format: "markdown" | "anki") {
    setExportMenuOpen(false)
    setExportLoading(true)
    const toastId = toast.loading(
      format === "markdown" ? "Preparing Markdown vault..." : "Preparing Anki deck..."
    )
    try {
      const res = await apiFetch(`/collections/${item.id}/export?format=${format}`)
      if (!res.ok) throw new Error(`Export failed: ${res.status}`)
      const blob = await res.blob()
      const disposition = res.headers.get("content-disposition") ?? ""
      const match = /filename=([^\s;]+)/.exec(disposition)
      const filename = match ? match[1] : format === "markdown" ? "vault.zip" : "deck.apkg"
      const a = document.createElement("a")
      a.href = URL.createObjectURL(blob)
      a.download = filename
      a.click()
      URL.revokeObjectURL(a.href)
      // Check for no-flashcards warning from backend
      const warning = res.headers.get("x-luminary-warning")
      if (warning) {
        toast.warning(warning, { id: toastId })
      } else {
        toast.success(
          format === "markdown" ? "Markdown vault downloaded" : "Anki deck downloaded",
          { id: toastId }
        )
      }
    } catch (err) {
      toast.error(`Export failed: ${err instanceof Error ? err.message : "Unknown error"}`, {
        id: toastId,
      })
    } finally {
      setExportLoading(false)
    }
  }

  const hasChildren = item.children.length > 0
  const paddingLeft = depth * 12 + 8

  const isEmpty = item.document_count === 0 && item.note_count === 0
  const kindLabel = isEmpty
    ? "Empty collection"
    : item.document_count > 0 && item.note_count > 0
      ? `${item.document_count} document${item.document_count === 1 ? "" : "s"}, ` +
        `${item.note_count} note${item.note_count === 1 ? "" : "s"}`
      : item.document_count > 0
        ? `${item.document_count} document${item.document_count === 1 ? "" : "s"}`
        : `${item.note_count} note${item.note_count === 1 ? "" : "s"}`
  const offKind = !isEmpty && (memberType === "document" ? item.document_count : item.note_count) === 0

  return (
    <>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-md px-2 py-0.5 text-body transition-colors",
          isActive
            ? "bg-hover font-medium text-ink-1"
            : isDragOver
              ? "bg-hover/60"
              : "text-ink-2 hover:bg-hover/60",
        )}
        style={{ paddingLeft }}
        draggable={false}
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragOver(true)
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragOver(false)
          const memberId = e.dataTransfer.getData(dragMime)
          if (memberId) dropMut.mutate(memberId)
        }}
      >
        {hasChildren ? (
          <IconButton
            label={isExpanded ? `Collapse ${item.name}` : `Expand ${item.name}`}
            tooltip={false}
            aria-expanded={isExpanded}
            onClick={onToggleExpand}
            className={ROW_ICON}
          >
            {isExpanded ? <ChevronDown /> : <ChevronRight />}
          </IconButton>
        ) : (
          <span aria-hidden className="size-5 shrink-0" />
        )}

        {renaming ? (
          <input
            ref={inputRef}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                commitRename()
              }
              if (e.key === "Escape") {
                setRenaming(false)
              }
            }}
            onBlur={commitRename}
            aria-label="Collection name"
            className="h-6 min-w-0 flex-1 rounded-sm border border-focus bg-raised px-1 text-ui text-ink-1 focus:outline-none"
          />
        ) : (
          <button
            type="button"
            aria-pressed={isActive}
            onClick={onSelect}
            onDoubleClick={startRename}
            className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: item.color }} />
            <span className={cn("min-w-0 flex-1 truncate", offKind && !isActive && "opacity-60")}>{item.name}</span>
            {/* Which pills are present IS the kind: documents, notes, or both. A zero pill is never rendered. */}
            {/* Gives way to the row actions, which would otherwise squeeze the name out. */}
            <span className="flex shrink-0 items-center gap-1 group-focus-within:hidden group-hover:hidden" title={kindLabel}>
              {item.document_count > 0 && <span className={cn(COUNT_PILL, "bg-info-soft text-info-fg")}>{item.document_count}d</span>}
              {item.note_count > 0 && <span className={cn(COUNT_PILL, "bg-caution-soft text-caution-fg")}>{item.note_count}n</span>}
              {isEmpty && <span className={cn(COUNT_PILL, "bg-sunken text-ink-3")}>empty</span>}
            </span>
          </button>
        )}

        {!renaming && (
          <div className="ml-0.5 hidden items-center group-focus-within:flex group-hover:flex">
            <IconButton label="Collection health" onClick={() => setHealthOpen(true)} className={ROW_ICON}>
              <Settings />
            </IconButton>
            <div className="relative">
              <IconButton
                label="Export"
                aria-expanded={exportMenuOpen}
                onClick={() => setExportMenuOpen((v) => !v)}
                disabled={exportLoading}
                className={ROW_ICON}
              >
                <Download />
              </IconButton>
              {exportMenuOpen && (
                <div
                  className="absolute right-0 top-full z-50 mt-0.5 flex min-w-36 flex-col rounded-lg border border-hairline bg-raised p-1 shadow-overlay"
                  onMouseLeave={() => setExportMenuOpen(false)}
                >
                  <Button variant="ghost" onClick={() => void handleExport("markdown")} className={MENU_ITEM}>
                    Markdown Vault (.zip)
                  </Button>
                  <Button variant="ghost" onClick={() => void handleExport("anki")} className={MENU_ITEM}>
                    Anki Deck (.apkg)
                  </Button>
                </div>
              )}
            </div>
            <IconButton label="Rename" onClick={startRename} className={ROW_ICON}>
              <Pencil />
            </IconButton>
            <IconButton label="Delete" onClick={() => setConfirmDelete(true)} className={cn(ROW_ICON, "hover:text-danger")}>
              <Trash2 />
            </IconButton>
          </div>
        )}
      </div>

      {/* Collection health panel */}
      <CollectionHealthPanel
        open={healthOpen}
        collectionId={item.id}
        onClose={() => setHealthOpen(false)}
      />

      {/* Delete confirm dialog */}
      <Dialog open={confirmDelete} onOpenChange={(open) => !open && setConfirmDelete(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete collection?</DialogTitle>
            <DialogDescription>
              Delete &ldquo;{item.name}&rdquo;? Your documents and notes are not deleted —
              only the collection and its membership list.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => deleteMut.mutate()} disabled={deleteMut.isPending}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}



interface CollectionTreeProps {
  /** Scopes the count badge only; every collection stays listed. */
  contains?: CollectionTreeContains
  /** What a drop onto a row adds, and which list query that invalidates. */
  memberType?: CollectionMemberType
  /** dataTransfer key carrying the dragged row's id. */
  dragMime?: string
  /** Controlled selection. Omit to use the global activeCollectionId. */
  selectedId?: string | null
  onSelect?: (id: string | null) => void
}

export function CollectionTree({
  contains,
  memberType = "note",
  dragMime = NOTE_DRAG_MIME,
  selectedId,
  onSelect,
}: CollectionTreeProps = {}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const storeCollectionId = useAppStore((s) => s.activeCollectionId)
  const setActiveCollectionId = useAppStore((s) => s.setActiveCollectionId)
  const setActiveTag = useAppStore((s) => s.setActiveTag)

  const isControlled = onSelect !== undefined
  const activeCollectionId = isControlled ? (selectedId ?? null) : storeCollectionId

  function select(id: string | null) {
    if (isControlled) {
      onSelect(id)
      return
    }
    setActiveTag(null)
    setActiveCollectionId(id)
  }

  const {
    data: tree,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["collections-tree", contains ? `contains:${contains}` : "contains:all"],
    queryFn: () => fetchCollectionTree(contains),
    staleTime: 30_000,
    // Else a collection created on another surface waits out the staleTime.
    refetchOnMount: "always",
  })

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-1">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-7 w-full rounded" />
        ))}
      </div>
    )
  }

  if (isError) {
    return (
      <Notice
        className="px-2 py-1.5 text-caption"
        action={<Button onClick={() => void refetch()} className="h-6 px-2 text-caption">Retry</Button>}
      >
        Could not load collections
      </Notice>
    )
  }

  if (!tree || tree.length === 0) {
    return <p className="py-4 text-center text-caption text-ink-2">No collections yet. Create one with +.</p>
  }

  return (
    <div className="flex flex-col gap-0.5">
      {tree.map((item) => (
        <div key={item.id}>
          <CollectionTreeItemRow
            item={item}
            depth={0}
            isExpanded={expanded.has(item.id)}
            onToggleExpand={() => toggleExpand(item.id)}
            isActive={activeCollectionId === item.id}
            onSelect={() => select(activeCollectionId === item.id ? null : item.id)}
            memberType={memberType}
            dragMime={dragMime}
            onDeleted={() => {
              if (activeCollectionId === item.id) select(null)
            }}
          />
          {expanded.has(item.id) &&
            item.children.map((child) => (
              <CollectionTreeItemRow
                key={child.id}
                item={child}
                depth={1}
                isExpanded={false}
                onToggleExpand={() => {}}
                isActive={activeCollectionId === child.id}
                onSelect={() => select(activeCollectionId === child.id ? null : child.id)}
                memberType={memberType}
                dragMime={dragMime}
                onDeleted={() => {
                  if (activeCollectionId === child.id) select(null)
                }}
              />
            ))}
        </div>
      ))}
    </div>
  )
}
