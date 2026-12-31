import { Badge } from "@/components/ui/badge"
import { Button, IconButton } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Chip } from "@/components/ui/chip"
import { Progress } from "@/components/ui/progress"
import { cn } from "@/lib/utils"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { isDocumentErrored, isDocumentProcessing } from "@/lib/documentReadiness"
import { 
  Book, 
  BookOpen, 
  Bookmark, 
  Check,
  Code,
  Cpu,
  FileText,
  Film,
  FolderPlus,
  MessageSquare,
  Sparkles,
  Mic, 
  MoreVertical,
  Network,
  Plus,
  Star,
  StickyNote,
  Trash2, 
  X, 
  Zap 
} from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import type { DocAction } from "@/lib/docActionUtils"
import { DOC_ACTIONS } from "@/lib/docActionUtils"
import { isSurfaceVisible } from "@/lib/surfaceManifest"
import {
  addDocumentToCollection,
  fetchCollectionTree,
  removeDocumentFromCollection,
} from "@/lib/notesApi"
import { retagDocument } from "@/pages/Learning/api"
import { flattenCollectionTree, type CollectionTreeItem } from "@/lib/collectionUtils"
import type { DocumentKind, DocumentListItem } from "./types"
import {
  KIND_ICONS,
  Youtube,
  STATUS_LABELS,
  STATUS_VARIANTS,
  formatDuration,
  formatWordCount,
  isYouTubeDoc,
  relativeDate,
} from "./utils"
import { FacetChips } from "./FacetChips"
import { KIND_TONE } from "./kindTone"
import { DocumentCoverTile } from "./DocumentCoverTile"

import { apiPatch } from "@/lib/apiClient"
import { toast } from "sonner"
import { CreateCollectionDialog } from "@/components/CreateCollectionDialog"

function ProgressRing({ pct, size = 24 }: { pct: number; size?: number }) {
  const r = (size - 4) / 2
  const circ = 2 * Math.PI * r
  const dashOffset = circ - (pct / 100) * circ
  return (
    <svg width={size} height={size} className="shrink-0" aria-hidden="true">
      <circle
        cx={size / 2} cy={size / 2} r={r}
        fill="none" stroke="currentColor" strokeWidth={2}
        className="text-muted/30"
      />
      <circle
        cx={size / 2} cy={size / 2} r={r}
        fill="none" stroke="currentColor" strokeWidth={2}
        strokeDasharray={circ} strokeDashoffset={dashOffset}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        className="text-primary"
      />
    </svg>
  )
}

// The kind's colour is the dot and the card's stripe (KIND_TONE); the label stays in ink.
const KIND_BADGE: Record<DocumentKind, { label: string; icon: typeof Book }> = {
  book: { label: "Book", icon: Book },
  technical: { label: "Technical", icon: Cpu },
  paper: { label: "Paper", icon: FileText },
  conversation: { label: "Conversation", icon: MessageSquare },
  notes: { label: "Notes", icon: StickyNote },
  code: { label: "Code", icon: Code },
  audio: { label: "Audio", icon: Mic },
  video: { label: "Video", icon: Film },
}

const YOUTUBE_BADGE = { label: "YouTube" }
const KINDLE_SOURCE_BADGE = { label: "Kindle" }

// What a reader can choose from the badge. A recording's kind follows its file format.
const EDITABLE_KINDS: DocumentKind[] = ["book", "technical", "paper", "conversation", "notes"]

// The card's small icon controls (favourite, actions, delete, back): 24px, 14px glyph.
const CARD_ICON = "size-6 [&_svg]:size-3.5"

// Row actions inside the card's portal menus: full-width, left-aligned, compact.
const MENU_ITEM = "h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-body font-normal text-ink-1 [&_svg]:size-3.5"

const ACTION_ICONS: Record<DocAction, typeof BookOpen> = {
  read: BookOpen,
  chat: MessageSquare,
  study: Zap,
  notes: StickyNote,
  viz: Network,
}

interface DocumentCardProps {
  doc: DocumentListItem
  onClick: (id: string) => void
  onDelete?: (id: string) => void
  onAction?: (docId: string, action: DocAction) => void
  selected?: boolean
  onSelect?: (id: string, selected: boolean) => void
  selectMode?: boolean
  onToggleFavorite?: (docId: string, isFavorite: boolean) => void
}

export function DocumentCard({
  doc,
  onClick,
  onDelete,
  onAction,
  selected = false,
  onSelect,
  selectMode = false,
  onToggleFavorite,
}: DocumentCardProps) {
  const isYouTube = isYouTubeDoc(doc)
  const isKindleSource = doc.tags.includes("kindle")
  const Icon = isYouTube ? Youtube : KIND_ICONS[doc.kind]
  const isProcessing = isDocumentProcessing(doc)
  const isErrored = isDocumentErrored(doc)
  const badge = isYouTube ? { ...YOUTUBE_BADGE, icon: Youtube } : (isKindleSource ? { ...KINDLE_SOURCE_BADGE, icon: Bookmark } : KIND_BADGE[doc.kind])
  const navigate = useNavigate()
  // "View in graph" only makes sense when the Map surface ships in this build;
  // it's trimmed from public bundles, so drop the action there.
  const visibleActions = DOC_ACTIONS.filter(
    ({ action }) => action !== "viz" || isSurfaceVisible("map"),
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [kindMenuOpen, setKindMenuOpen] = useState(false)
  const kindMenuRef = useRef<HTMLDivElement>(null)
  const canChangeKind = EDITABLE_KINDS.includes(doc.kind)
  const [actionMenuOpen, setActionMenuOpen] = useState(false)
  const actionMenuRef = useRef<HTMLDivElement>(null)
  const [collectionPickerOpen, setCollectionPickerOpen] = useState(false)
  const [collections, setCollections] = useState<CollectionTreeItem[] | null>(null)
  const [collectionsLoading, setCollectionsLoading] = useState(false)
  // Optimistic overlay on doc.collections, which stays the source of truth.
  const [pendingMembership, setPendingMembership] = useState<Map<string, boolean>>(new Map())
  const [newCollectionOpen, setNewCollectionOpen] = useState(false)
  const [collectionFilter, setCollectionFilter] = useState("")
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const queryClient = useQueryClient()
  const [retagState, setRetagState] = useState<"idle" | "running" | "done">("idle")
  const [retagAdded, setRetagAdded] = useState<number | null>(null)
  const [isFavoriteOptimistic, setIsFavoriteOptimistic] = useState<boolean | null>(null)
  const isFav = isFavoriteOptimistic !== null ? isFavoriteOptimistic : Boolean(doc.is_favorite)

  async function handleToggleFavorite(e: React.MouseEvent) {
    e.stopPropagation()
    const nextFav = !isFav
    setIsFavoriteOptimistic(nextFav)
    try {
      if (onToggleFavorite) {
        onToggleFavorite(doc.id, nextFav)
      } else {
        await apiPatch(`/documents/${doc.id}`, { is_favorite: nextFav })
        void queryClient.invalidateQueries({ queryKey: ["documents"] })
        void queryClient.invalidateQueries({ queryKey: ["library-facets"] })
        void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
      }
      toast.success(nextFav ? "Added to favorites" : "Removed from favorites")
    } catch {
      setIsFavoriteOptimistic(!nextFav)
      toast.error("Failed to update favorite")
    }
  }

  // Close popover on outside click
  useEffect(() => {
    if (!kindMenuOpen && !actionMenuOpen) return
    function handleClick(e: MouseEvent) {
      if (kindMenuOpen && kindMenuRef.current && !kindMenuRef.current.contains(e.target as Node)) {
        setKindMenuOpen(false)
      }
      // The menu is portalled to body, so it is not inside actionMenuRef.
      if (
        actionMenuOpen &&
        actionMenuRef.current &&
        !actionMenuRef.current.contains(e.target as Node) &&
        !menuRef.current?.contains(e.target as Node)
      ) {
        setActionMenuOpen(false)
        setCollectionPickerOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClick)
    return () => document.removeEventListener("mousedown", handleClick)
  }, [kindMenuOpen, actionMenuOpen])

  async function handleKindChange(kind: DocumentKind) {
    setKindMenuOpen(false)
    if (kind === doc.kind) return
    try {
      await apiPatch(`/documents/${doc.id}`, { kind })
      void queryClient.invalidateQueries({ queryKey: ["documents"] })
      void queryClient.invalidateQueries({ queryKey: ["library-facets"] })
      void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
    } catch {
      toast.error("Could not change the document's type")
    }
  }

  const flatCollections = collections ? flattenCollectionTree(collections) : []
  const showCollectionFilter = flatCollections.length > 7
  const visibleCollections = collectionFilter.trim()
    ? flatCollections.filter((c) =>
        c.name.toLowerCase().includes(collectionFilter.trim().toLowerCase()),
      )
    : flatCollections

  // The card sets overflow-hidden, so the menu is portalled to body and
  // anchored here. Styles are written directly to avoid a re-render per frame.
  useLayoutEffect(() => {
    if (!actionMenuOpen) return
    const place = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const rect = trigger.getBoundingClientRect()
      const top = rect.bottom + 4
      menu.style.top = `${top}px`
      menu.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`
      menu.style.maxHeight = `${Math.max(180, window.innerHeight - top - 12)}px`
    }
    place()
    // Capture phase: the scroller is an ancestor, not window.
    window.addEventListener("scroll", place, true)
    window.addEventListener("resize", place)
    return () => {
      window.removeEventListener("scroll", place, true)
      window.removeEventListener("resize", place)
    }
  }, [actionMenuOpen, collectionPickerOpen, showCollectionFilter])

  function handleCardClick(e: React.MouseEvent) {
    if (selectMode && onSelect) {
      e.preventDefault()
      onSelect(doc.id, !selected)
      return
    }
    onClick(doc.id)
  }

  function handleCheckboxChange(e: React.ChangeEvent<HTMLInputElement>) {
    e.stopPropagation()
    onSelect?.(doc.id, e.target.checked)
  }

  async function handleOpenCollectionPicker() {
    setCollectionPickerOpen(true)
    setCollectionFilter("")
    if (collections !== null || collectionsLoading) return
    setCollectionsLoading(true)
    try {
      const tree = await fetchCollectionTree()
      setCollections(tree)
    } finally {
      setCollectionsLoading(false)
    }
  }

  function isMember(collectionId: string): boolean {
    const pending = pendingMembership.get(collectionId)
    if (pending !== undefined) return pending
    return (doc.collections ?? []).some((c) => c.id === collectionId)
  }

  async function handleToggleCollection(collectionId: string, name: string) {
    const adding = !isMember(collectionId)
    setPendingMembership((prev) => new Map(prev).set(collectionId, adding))
    try {
      if (adding) await addDocumentToCollection(collectionId, doc.id)
      else await removeDocumentFromCollection(collectionId, doc.id)
      toast.success(adding ? `Added to ${name}` : `Removed from ${name}`)
      // The card's own chips and the rail's badges live in other queries.
      void queryClient.invalidateQueries({ queryKey: ["collections-tree"] })
      void queryClient.invalidateQueries({ queryKey: ["documents"] })
      // Hold long enough for the tick to register, then close.
      window.setTimeout(() => {
        setCollectionPickerOpen(false)
        setActionMenuOpen(false)
      }, 450)
    } catch {
      setPendingMembership((prev) => {
        const next = new Map(prev)
        next.delete(collectionId)
        return next
      })
      toast.error(adding ? `Could not add to ${name}` : `Could not remove from ${name}`)
    }
  }

  async function handleCollectionCreated(created: { id: string; name: string }) {
    await handleToggleCollection(created.id, created.name)
    setCollections(await fetchCollectionTree())
  }

  async function handleRetag() {
    if (retagState === "running") return
    setRetagState("running")
    setRetagAdded(null)
    try {
      const res = await retagDocument(doc.id)
      setRetagAdded(res.added)
      setRetagState("done")
    } catch {
      setRetagState("idle")
    }
  }

  const tone = KIND_TONE[doc.kind] ?? KIND_TONE.notes

  return (
    <Card
      className={cn(
        "group cursor-pointer select-none overflow-hidden shadow-none transition-colors duration-200 hover:shadow-none",
        selected ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "hover:border-line-strong",
        isProcessing && "opacity-70",
        isErrored && "border-negative/40",
      )}
      draggable={!selectMode}
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-luminary-doc-id", doc.id)
        e.dataTransfer.effectAllowed = "copy"
      }}
      onClick={handleCardClick}
      title={
        isProcessing
          ? "Document is still being ingested. Open it to see live progress."
          : isErrored
          ? "Ingestion failed. Open the card to retry or delete."
          : undefined
      }
    >
      {/* Accent band */}
      <div className={cn("h-1 w-full", tone.fill)} />
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          {onSelect && (
            <input
              type="checkbox"
              checked={selected}
              onChange={handleCheckboxChange}
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 h-4 w-4 rounded border-border accent-primary"
            />
          )}
          <Icon size={16} className="mt-0.5 shrink-0 text-ink-3" />
          <h3 className="line-clamp-2 break-words text-body font-semibold text-ink-1" title={doc.title}>
            {humanizeTitle(doc.title)}
          </h3>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Favorite Star Button */}
          {!selectMode && (
            <IconButton
              label={isFav ? "Remove from favorites" : "Add to favorites"}
              onClick={handleToggleFavorite}
              aria-pressed={isFav}
              className={cn(
                CARD_ICON,
                isFav ? "text-caution" : "text-ink-3 hover:text-caution sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100",
              )}
            >
              <Star className={cn(isFav && "fill-current")} />
            </IconButton>
          )}
          {/* Document action menu */}
          {onAction && !selectMode && (
            <div className="relative" ref={actionMenuRef}>
              <IconButton
                ref={triggerRef}
                label="Actions"
                aria-expanded={actionMenuOpen}
                onClick={(e) => {
                  e.stopPropagation()
                  setActionMenuOpen((v) => !v)
                }}
                className={cn(CARD_ICON, "sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100")}
              >
                <MoreVertical />
              </IconButton>
              {actionMenuOpen && createPortal(
                <div
                  ref={menuRef}
                  className="fixed z-50 flex w-56 flex-col overflow-hidden rounded-lg border border-hairline bg-raised p-1 shadow-overlay"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!collectionPickerOpen && (
                    <>
                      {visibleActions.map(({ action, label }) => {
                        const ActionIcon = ACTION_ICONS[action]
                        return (
                          <Button
                            key={action}
                            variant="ghost"
                            onClick={() => {
                              setActionMenuOpen(false)
                              onAction(doc.id, action)
                            }}
                            className={MENU_ITEM}
                          >
                            <ActionIcon aria-hidden className="text-ink-2" />
                            {label}
                          </Button>
                        )
                      })}
                      <div className="my-1 h-px bg-hairline" />
                      <Button variant="ghost" onClick={() => void handleOpenCollectionPicker()} className={MENU_ITEM}>
                        <FolderPlus aria-hidden className="text-ink-2" />
                        Add to collection…
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => void handleRetag()}
                        disabled={retagState === "running"}
                        className={MENU_ITEM}
                      >
                        <Sparkles aria-hidden className="text-ink-2" />
                        {retagState === "running"
                          ? "Re-tagging…"
                          : retagState === "done"
                            ? retagAdded && retagAdded > 0
                              ? `Re-tag (added ${retagAdded})`
                              : "Re-tag (no new tags)"
                            : "Re-tag"}
                      </Button>
                    </>
                  )}
                  {collectionPickerOpen && (
                    <div className="flex min-h-0 flex-1 flex-col">
                      <div className="flex shrink-0 items-center justify-between px-2 py-1 text-xs text-muted-foreground">
                        <span>Add to collection</span>
                        <IconButton label="Back" onClick={() => setCollectionPickerOpen(false)} className={CARD_ICON}>
                          <X />
                        </IconButton>
                      </div>
                      {/* Sub-collections sit under their parents, so the list is
                          not alphabetical and a name can fall well below the
                          fold. Filtering beats scrolling past nesting. */}
                      {showCollectionFilter && (
                        <input
                          autoFocus
                          value={collectionFilter}
                          onChange={(e) => setCollectionFilter(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          placeholder="Filter collections…"
                          className="mx-2 mb-1 shrink-0 rounded border border-border bg-background px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                        />
                      )}
                      <div className="min-h-0 flex-1 overflow-y-auto">
                        {collectionsLoading && (
                          <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</p>
                        )}
                        {!collectionsLoading && collections && collections.length === 0 && (
                          <p className="px-2 py-1.5 text-xs text-muted-foreground">No collections yet</p>
                        )}
                        {!collectionsLoading &&
                          collections &&
                          collections.length > 0 &&
                          visibleCollections.length === 0 && (
                            <p className="px-2 py-1.5 text-xs text-muted-foreground">
                              No collection matches “{collectionFilter.trim()}”
                            </p>
                          )}
                        {!collectionsLoading && collections && collections.length > 0 && (
                          visibleCollections.map((col) => {
                            const member = isMember(col.id)
                            const isChild = !collections.some((root) => root.id === col.id)
                            return (
                              <Button
                                key={col.id}
                                variant="ghost"
                                onClick={() => void handleToggleCollection(col.id, col.name)}
                                title={member ? `Remove from ${col.name}` : `Add to ${col.name}`}
                                className={cn("group/row [&_svg]:size-3", MENU_ITEM, isChild && "pl-5")}
                              >
                                <span
                                  className="h-2 w-2 shrink-0 rounded-sm"
                                  style={{ backgroundColor: col.color }}
                                />
                                <span className="flex-1 truncate">{col.name}</span>
                                {member && (
                                  <>
                                    <Check aria-hidden className="text-primary group-hover/row:hidden" />
                                    <X aria-hidden className="hidden text-destructive group-hover/row:block" />
                                  </>
                                )}
                              </Button>
                            )
                          })
                        )}
                      </div>
                      {/* Outside the scroll area so it stays reachable however
                          many collections exist. */}
                      {!collectionsLoading && collections && (
                        <Button
                          variant="ghost"
                          onClick={() => setNewCollectionOpen(true)}
                          className={cn(MENU_ITEM, "mt-1 shrink-0 rounded-none border-t border-hairline text-primary [&_svg]:size-3")}
                        >
                          <Plus aria-hidden />
                          <span className="flex-1 truncate">New collection…</span>
                        </Button>
                      )}
                    </div>
                  )}
                </div>,
                document.body,
              )}
            </div>
          )}
          {onDelete && !selectMode && (
            <IconButton
              label={`Delete ${humanizeTitle(doc.title)}`}
              onClick={(e) => {
                e.stopPropagation()
                setConfirmDelete(true)
              }}
              className={cn(CARD_ICON, "opacity-0 hover:bg-danger/10 hover:text-danger group-hover:opacity-100 focus-visible:opacity-100")}
            >
              <Trash2 />
            </IconButton>
          )}
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <div className="relative inline-block" ref={kindMenuRef}>
          <Button
            disabled={!canChangeKind}
            aria-expanded={canChangeKind ? kindMenuOpen : undefined}
            onClick={(e) => {
              e.stopPropagation()
              setKindMenuOpen((v) => !v)
            }}
            title={canChangeKind ? "Change document type" : undefined}
            className="h-6 gap-1.5 rounded-full px-2 text-eyebrow font-bold uppercase text-ink-2 disabled:opacity-100 [&_svg]:size-2.5"
          >
            <span aria-hidden className={cn("size-1.5 rounded-full", tone.fill)} />
            {badge.icon && <badge.icon aria-hidden />}
            {badge.label}
          </Button>

          {kindMenuOpen && (
            <div
              className="absolute left-0 top-full z-20 mt-1 w-52 rounded-lg border border-hairline bg-raised p-2 shadow-overlay"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="mb-1.5 px-1 text-caption text-ink-2">
                Reprocess the document to re-chunk it as this type.
              </p>
              {EDITABLE_KINDS.map((k) => (
                <Button
                  key={k}
                  variant="ghost"
                  onClick={() => void handleKindChange(k)}
                  className={cn(MENU_ITEM, "[&_svg]:size-3", doc.kind === k && "font-medium")}
                >
                  {doc.kind === k ? <Check aria-hidden className="text-primary" /> : <span className="w-3" />}
                  <span aria-hidden className={cn("size-1.5 rounded-full", KIND_TONE[k].fill)} />
                  {KIND_BADGE[k].label}
                </Button>
              ))}
            </div>
          )}
        </div>
        {isProcessing ? (
          <Badge variant="caution">Processing…</Badge>
        ) : isErrored ? (
          <Badge variant="negative">Failed</Badge>
        ) : (
          <Badge variant={STATUS_VARIANTS[doc.learning_status]}>
            {STATUS_LABELS[doc.learning_status]}
          </Badge>
        )}
      </div>

      <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span>{formatWordCount(doc.word_count)}</span>
        <span>·</span>
        <span>{relativeDate(doc.created_at)}</span>
        {doc.audio_duration_seconds != null && (
          <>
            <span>·</span>
            <span>{formatDuration(doc.audio_duration_seconds)}</span>
          </>
        )}
      </div>

      <FacetChips facets={doc.facets} className="mt-1.5" />

      {doc.enrichment_status && (
        <span className={cn(
          "mt-1.5 inline-block rounded-full px-2 py-0.5 text-xs",
          (doc.enrichment_status === "pending" || doc.enrichment_status === "running") && "animate-pulse bg-info-soft text-info-fg",
          doc.enrichment_status === "done" && "bg-positive-soft text-positive-fg",
          doc.enrichment_status === "failed" && "bg-caution-soft text-caution-fg",
          doc.enrichment_status === "skipped" && "bg-muted text-muted-foreground",
        )}>
          {/* "Enriching" names the work, "Ready" names the state the reader cares
              about. The old pair did neither: "Images ready" described one of six
              job types as though it were the document's state, and "Analysis
              complete" named a step nobody outside the code knows the shape of.
              One label for done, because the reader's question is only ever
              "is this finished". */}
          {(doc.enrichment_status === "pending" || doc.enrichment_status === "running") && "Enriching\u2026"}
          {doc.enrichment_status === "done" && "Ready"}
          {doc.enrichment_status === "failed" && "Enrichment failed"}
          {/* An uninstalled optional component. Nothing failed, so this must
              not wear the failure colour. */}
          {doc.enrichment_status === "skipped" && "Figures not analyzed"}
        </span>
      )}

      {/* Visual cover / thumbnail / resonance tile */}
      <DocumentCoverTile doc={doc} />

      {doc.flashcard_count > 0 && (
        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span>{doc.flashcard_count} flashcard{doc.flashcard_count !== 1 ? "s" : ""}</span>
          {doc.mastery_pct !== null && (
            <>
              <span>·</span>
              <span
                className="flex items-center gap-1"
                title={`Mastery: ${doc.mastery_pct}%`}
              >
                <ProgressRing pct={doc.mastery_pct} size={16} />
                <span>{Math.round(doc.mastery_pct)}% mastery</span>
              </span>
            </>
          )}
        </div>
      )}

      {/* Compact tag-count indicator. The full chip cloud + add/remove lives
          in the reader's Tags tab now -- packing 50+ chips into the card
          drowns out the rest of the metadata. */}
      {doc.tags.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {doc.tags.length} tag{doc.tags.length === 1 ? "" : "s"}
        </p>
      )}

      {/* Collection membership chips (plan 2E.5). The add affordance is
          rendered inline whether or not the doc has any collections yet --
          previously discovery relied on the hover-only MoreVertical menu,
          which left users thinking older docs couldn't be added. */}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {doc.collections?.slice(0, 2).map((c) => (
          <Chip
            key={c.id}
            onClick={(e) => {
              e.stopPropagation()
              navigate(`/collections/${c.id}`)
            }}
            className="h-6 gap-1 px-2 text-caption"
            title={`Open collection: ${c.name}`}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: c.color }}
            />
            <span className="truncate max-w-[8rem]">{c.name}</span>
          </Chip>
        ))}
        {doc.collections && doc.collections.length > 2 && (
          <span
            className="rounded-full bg-muted px-2 py-0.5 text-caption text-muted-foreground"
            title={doc.collections
              .slice(2)
              .map((c) => c.name)
              .join(", ")}
          >
            +{doc.collections.length - 2}
          </span>
        )}
        <Chip
          onClick={(e) => {
            e.stopPropagation()
            // Open the action menu and route straight to the collection
            // picker step so the user lands on the right surface in one
            // click instead of fishing through the action menu.
            setActionMenuOpen(true)
            void handleOpenCollectionPicker()
          }}
          className="h-6 gap-1 border-dashed px-2 text-caption [&_svg]:size-2.5"
          title="Add this document to a collection"
        >
          <FolderPlus aria-hidden />
          <span>
            {doc.collections && doc.collections.length > 0 ? "Add" : "Add to collection"}
          </span>
        </Chip>
      </div>

      {/* Reading progress bar — shown when at least one section has been read */}
      {doc.reading_progress_pct > 0 && (
        <div className="mt-2">
          <Progress value={doc.reading_progress_pct * 100} className="h-1" />
        </div>
      )}

      {/* Objective progress ring — shown only when objectives have been extracted */}
      {doc.objective_progress_pct !== null && (
        <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <ProgressRing pct={doc.objective_progress_pct} size={24} />
          <span>{Math.round(doc.objective_progress_pct)}% objectives covered</span>
        </div>
      )}

      {/* Card click-through would open the document behind the dialog. */}
      <div onClick={(e) => e.stopPropagation()}>
        <CreateCollectionDialog
          open={newCollectionOpen}
          onClose={() => setNewCollectionOpen(false)}
          onSaved={(created) => void handleCollectionCreated(created)}
        />
      </div>

      {/* Inline delete confirmation */}
      {confirmDelete && (
        <div
          className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-xs text-foreground mb-2">
            Delete <span className="font-semibold">{humanizeTitle(doc.title)}</span>?
            {isProcessing
              ? " The in-flight ingestion will be cancelled."
              : " This cannot be undone. Your notes on it are kept in Notes."}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              onClick={(e) => {
                e.stopPropagation()
                setConfirmDelete(false)
              }}
              className="h-7 px-2.5 text-caption"
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={(e) => {
                e.stopPropagation()
                setConfirmDelete(false)
                onDelete?.(doc.id)
              }}
              className="h-7 px-2.5 text-caption"
            >
              Delete
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}
