/**
 * /notes — notes list + filters. Both existing notes and new ones open the same
 * full editor (NotePage): /notes/:id and /notes/new respectively. QuickNoteComposer
 * remains for capture-with-content flows (reader clips, gap-analysis preload).
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, BookOpen, Download, Feather, FileText, Loader2, Network, Newspaper, PanelLeftOpen, Pencil, Plus, Star, StickyNote, Tag, Trash2, Wand2, X } from "lucide-react"
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useBackNavigation } from "@/hooks/useBackNavigation"
import { NEW_NOTE_ROUTE_ID } from "@/lib/noteAutosave"
import { toast } from "sonner"
import { CollectionTree } from "@/components/CollectionTree"
import { CreateCollectionDialog } from "@/components/CreateCollectionDialog"
import { TagTree } from "@/components/TagTree"
import { GapDetectDialog } from "@/components/GapDetectDialog"
import { OrganizationPlanDialog, type NamingViolation } from "@/components/OrganizationPlanDialog"
import { GenerateFlashcardsDialog } from "@/components/GenerateFlashcardsDialog"
import { QuickNoteComposer } from "@/components/notes/QuickNoteComposer"
import type { BlogKind } from "@/lib/blogApi"

// Publishing to a personal site is a full-mode surface. Folded at build time,
// as `FocusTimerPill` in App.tsx is: a public build drops these imports and
// every /blog call with them.
const BLOG = import.meta.env.VITE_LUMINARY_MODE === "full"
const BlogsPanel = BLOG
  ? lazy(() => import("@/components/blog/BlogsPanel").then((m) => ({ default: m.BlogsPanel })))
  : null
const BlogPublishDialog = BLOG
  ? lazy(() =>
      import("@/components/blog/BlogPublishDialog").then((m) => ({
        default: m.BlogPublishDialog,
      })),
    )
  : null
import { useDebounce } from "@/hooks/useDebounce"
import { Skeleton } from "@/components/ui/skeleton"
import { Button, IconButton } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { EmptyState } from "@/components/ui/empty-state"
import { Notice } from "@/components/ui/notice"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ViewToggle } from "@/components/library/ViewToggle"
import { logger } from "@/lib/logger"
import { downloadNoteMarkdown } from "@/lib/noteExport"
import { dispatchTagNavigate } from "@/lib/noteNavigateUtils"
import { useTimeOnTask } from "@/lib/useTimeOnTask"
import { cn, stripMarkdown } from "@/lib/utils"
import { formatDate, relativeDate } from "@/components/library/utils"
import { useAppStore } from "@/store"

import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/apiClient"
import { flattenCollectionTree } from "@/lib/collectionUtils"
import {
  backfillNoteDescriptions,
  deleteNote,
  fetchCollectionTree,
  toggleNoteFavorite,
  type Note,
} from "@/lib/notesApi"

const SMALL = "h-6 px-2 text-caption"
const CARD_ICON = "size-6 [&_svg]:size-3.5"
const PUBLISH = "h-6 gap-1 rounded-full px-2 text-caption [&_svg]:size-3"
const BULK = "hidden sm:inline-flex"

/** A sidebar filter: one of All, Favorites, Journal, Blog. */
function SideNavItem({ active, onClick, icon, label, count }: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  count?: number
}) {
  return (
    <Button
      variant="ghost"
      aria-pressed={active}
      onClick={onClick}
      className={cn("h-9 justify-start gap-2 px-3 text-body font-normal [&_svg]:size-3.5", active && "bg-hover font-medium text-ink-1")}
    >
      {icon}
      {label}
      {count !== undefined && <span className="ml-auto text-caption tabular-nums text-ink-2">{count}</span>}
    </Button>
  )
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface GroupInfo { name: string; count: number }
interface TagInfo { name: string; count: number }
interface GroupsData {
  groups: GroupInfo[]
  tags: TagInfo[]
  total_notes: number
  favorites_count?: number
}

interface DocumentItem {
  id: string
  title: string
}

interface Clip {
  id: string
  document_id: string
  section_id: string | null
  section_heading: string | null
  pdf_page_number: number | null
  selected_text: string
  user_note: string
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function fetchNotes(
  documentId?: string,
  tag?: string,
  collectionId?: string,
  favorite?: boolean,
): Promise<Note[]> {
  return apiGet<Note[]>("/notes", {
    document_id: documentId,
    tag,
    collection_id: collectionId,
    favorite,
  })
}

async function fetchGroups(): Promise<GroupsData> {
  try {
    return await apiGet<GroupsData>("/notes/groups")
  } catch {
    return { groups: [], tags: [], total_notes: 0 }
  }
}

async function fetchDocumentList(): Promise<DocumentItem[]> {
  try {
    const data = await apiGet<{ items?: DocumentItem[] } | DocumentItem[]>("/documents", {
      page_size: 100,
    })
    return Array.isArray(data) ? data : (data.items ?? [])
  } catch {
    return []
  }
}

async function fetchClips(documentId?: string): Promise<Clip[]> {
  return apiGet<Clip[]>("/clips", { document_id: documentId })
}

const patchClipNote = (id: string, userNote: string): Promise<Clip> =>
  apiPatch<Clip>(`/clips/${id}`, { user_note: userNote })

const deleteClip = (id: string): Promise<void> => apiDelete(`/clips/${id}`)

async function createNoteFromClip(clip: Clip, docTitle: string): Promise<{ id: string }> {
  const body = `> ${clip.selected_text}\n\n*Source: ${docTitle}${clip.section_heading ? ` — ${clip.section_heading}` : ""}*`
  return apiPost<{ id: string }>("/notes", {
    content: body,
    tags: ["clip"],
    document_id: clip.document_id,
    section_id: clip.section_id ?? null,
  })
}

// ---------------------------------------------------------------------------
// Cluster suggestion types + API helpers
// ---------------------------------------------------------------------------

interface ClusterNotePreview {
  note_id: string
  excerpt: string
}

interface ClusterSuggestion {
  id: string
  suggested_name: string
  note_ids: string[]
  note_count: number
  confidence_score: number
  status: string
  created_at: string
  previews: ClusterNotePreview[]
}

const fetchClusterSuggestions = (): Promise<ClusterSuggestion[]> =>
  apiGet<ClusterSuggestion[]>("/notes/cluster/suggestions")

const postCluster = (): Promise<{
  queued?: boolean
  cached?: boolean
  total_notes?: number
  last_run?: string
}> => apiPost("/notes/cluster")

const fetchNamingViolations = (): Promise<NamingViolation[]> =>
  apiPost<NamingViolation[]>("/notes/cluster/normalize-check")

// Individual accept/reject API helpers removed; OrganizationPlanDialog uses batch-accept.
// Backend endpoints preserved for backward compatibility.

interface NoteSearchItem {
  note_id: string
  content: string
  tags: string[]
  group_name: string | null
  document_id: string | null
  score: number
  source: string
}

interface NoteSearchResponse {
  query: string
  results: NoteSearchItem[]
  total: number
}

const fetchNoteSearch = (q: string, k = 10): Promise<NoteSearchResponse> =>
  apiGet<NoteSearchResponse>("/notes/search", { q, k })

// ---------------------------------------------------------------------------
// ClipCard — single clip entry in Reading Journal
// ---------------------------------------------------------------------------

interface ClipCardProps {
  clip: Clip
  docTitle: string
  onDeleted: () => void
  onConvertToNote: (clip: Clip) => void
  onCreateFlashcard: (clip: Clip) => void
  navigate: (url: string) => void
}

function ClipCard({ clip, docTitle, onDeleted, onConvertToNote, onCreateFlashcard, navigate }: ClipCardProps) {
  const [confirming, setConfirming] = useState(false)
  const [noteText, setNoteText] = useState(clip.user_note)
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const abortRef = useRef<AbortController | null>(null)
  const qc = useQueryClient()

  const deleteMut = useMutation({
    mutationFn: () => deleteClip(clip.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["clips"] })
      onDeleted()
    },
  })

  async function handleNoteBlur() {
    if (noteText === clip.user_note) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setSaveStatus("saving")
    try {
      await patchClipNote(clip.id, noteText)
      setSaveStatus("saved")
      void qc.invalidateQueries({ queryKey: ["clips"] })
      setTimeout(() => setSaveStatus("idle"), 2000)
    } catch {
      if (!controller.signal.aborted) setSaveStatus("error")
    }
  }

  const attribution = [
    docTitle,
    clip.section_heading,
  ]
    .filter(Boolean)
    .join(" — ")

  const sourceUrl = clip.section_id
    ? `/library?doc=${clip.document_id}&section_id=${clip.section_id}`
    : clip.pdf_page_number
      ? `/library?doc=${clip.document_id}&page=${clip.pdf_page_number}`
      : `/library?doc=${clip.document_id}`

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-hairline bg-raised p-3">
      <blockquote className="border-l-4 border-l-line-strong pl-3 text-body italic text-ink-1">
        {clip.selected_text}
      </blockquote>

      <p className="text-caption text-ink-2">{attribution}</p>

      <div className="relative">
        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          onBlur={() => void handleNoteBlur()}
          placeholder="Add your note..."
          aria-label="Your note on this clip"
          className="w-full resize-none rounded-md border border-hairline bg-sunken px-2 py-1.5 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
          rows={2}
        />
        {saveStatus === "saving" && (
          <span role="status" className="absolute bottom-1 right-2 text-caption text-ink-2">Saving...</span>
        )}
        {saveStatus === "saved" && (
          <span role="status" className="absolute bottom-1 right-2 text-caption text-positive-fg">Saved</span>
        )}
        {saveStatus === "error" && (
          <span role="alert" className="absolute bottom-1 right-2 text-caption text-negative-fg">Save failed</span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-caption">
        <Button onClick={() => navigate(sourceUrl)} className={SMALL}>Navigate to source</Button>
        <Button onClick={() => onConvertToNote(clip)} className={SMALL}>Convert to Note</Button>
        <Button onClick={() => onCreateFlashcard(clip)} className={SMALL}>Create Flashcard</Button>
        <div className="flex-1" />
        <span className="text-ink-2">{relativeDate(clip.created_at)}</span>
        {confirming ? (
          <>
            <Button variant="danger" onClick={() => deleteMut.mutate()} disabled={deleteMut.isPending} className={SMALL}>
              Yes
            </Button>
            <Button onClick={() => setConfirming(false)} className={SMALL}>No</Button>
          </>
        ) : (
          <IconButton label="Delete clip" onClick={() => setConfirming(true)} className="size-6 hover:text-danger [&_svg]:size-3">
            <Trash2 />
          </IconButton>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// ReadingJournalTab
// ---------------------------------------------------------------------------

interface ReadingJournalTabProps {
  documents: DocumentItem[]
  onConvertToNote: (clip: Clip) => void
  onCreateFlashcard: (clip: Clip) => void
  navigate: (url: string) => void
}

function ReadingJournalTab({ documents, onConvertToNote, onCreateFlashcard, navigate }: ReadingJournalTabProps) {
  const [groupByDoc, setGroupByDoc] = useState(false)
  const qc = useQueryClient()

  const { data: clips, isLoading, isError, refetch } = useQuery({
    queryKey: ["clips"],
    queryFn: () => fetchClips(),
  })

  const docTitleMap = Object.fromEntries(documents.map((d) => [d.id, d.title]))

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-28 w-full rounded-lg" />
        ))}
      </div>
    )
  }

  if (isError) {
    return (
      <Notice action={<Button onClick={() => void refetch()}>Retry</Button>}>Could not load clips</Notice>
    )
  }

  if (!clips || clips.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center">
        <BookOpen size={32} className="text-muted-foreground/50" />
        <p className="text-base font-medium text-foreground">No clips yet</p>
        <p className="text-sm text-muted-foreground">
          Select text in the Document Reader and click &ldquo;Clip&rdquo; to save a passage.
        </p>
      </div>
    )
  }

  function handleDeleted() {
    void qc.invalidateQueries({ queryKey: ["clips"] })
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar */}
      <div className="flex items-center gap-2">
        <label className="flex cursor-pointer select-none items-center gap-1.5 text-caption text-ink-2">
          <input
            type="checkbox"
            checked={groupByDoc}
            onChange={(e) => setGroupByDoc(e.target.checked)}
            className="size-3.5 rounded-sm accent-action"
          />
          Group by document
        </label>
        <span className="ml-auto text-caption text-ink-2">{clips.length} clip{clips.length !== 1 ? "s" : ""}</span>
      </div>

      {groupByDoc ? (
        // Grouped view — native <details>/<summary> (no shadcn Accordion)
        (() => {
          const grouped = clips.reduce<Record<string, Clip[]>>((acc, c) => {
            const key = c.document_id
            ;(acc[key] ??= []).push(c)
            return acc
          }, {})
          return Object.entries(grouped).map(([docId, docClips]) => (
            <details key={docId} open className="rounded-xl border border-hairline">
              <summary className="cursor-pointer select-none rounded-t-xl bg-sunken px-3 py-2 text-body font-medium text-ink-1">
                {docTitleMap[docId] ?? docId}
                <span className="ml-2 text-caption font-normal text-ink-2">
                  {docClips.length} clip{docClips.length !== 1 ? "s" : ""}
                </span>
              </summary>
              <div className="flex flex-col gap-2 p-2">
                {docClips.map((clip) => (
                  <ClipCard
                    key={clip.id}
                    clip={clip}
                    docTitle={docTitleMap[clip.document_id] ?? clip.document_id}
                    onDeleted={handleDeleted}
                    onConvertToNote={onConvertToNote}
                    onCreateFlashcard={onCreateFlashcard}
                    navigate={navigate}
                  />
                ))}
              </div>
            </details>
          ))
        })()
      ) : (
        // Flat list — newest first
        clips.map((clip) => (
          <ClipCard
            key={clip.id}
            clip={clip}
            docTitle={docTitleMap[clip.document_id] ?? clip.document_id}
            onDeleted={handleDeleted}
            onConvertToNote={onConvertToNote}
            onCreateFlashcard={onCreateFlashcard}
            navigate={navigate}
          />
        ))
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// NoteCard — card view; click opens /notes/:id
// ---------------------------------------------------------------------------

interface NoteCardProps {
  note: Note
  onEdit: () => void
  onDeleted: () => void
}

// Fallback title when a note has none: the first few words of its content.
function deriveTitle(content: string): string {
  const firstLine = content.split("\n").map((l) => l.trim()).find(Boolean) ?? ""
  const clean = firstLine.replace(/^#+\s*/, "").replace(/[`*_>#~[\]]/g, "").trim()
  const words = clean.split(/\s+/).filter(Boolean)
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : words.join(" ")
}

function NoteCard({ note, onEdit, onDeleted }: NoteCardProps) {
  const [confirming, setConfirming] = useState(false)
  const [publishKind, setPublishKind] = useState<BlogKind | null>(null)
  const qc = useQueryClient()
  const navigate = useNavigate()
  // A note is publishable to a collection only when it belongs to one named for
  // that target (case-insensitive): "BLOG" -> blog, "THOUGHTS" -> thoughts.
  const collectionNames = useMemo(
    () => new Set((note.collections ?? []).map((c) => c.name.toLowerCase())),
    [note.collections],
  )
  const canPublishBlog = BLOG && collectionNames.has("blog")
  const canPublishThoughts = BLOG && collectionNames.has("thoughts")

  const deleteMut = useMutation({
    mutationFn: () => deleteNote(note.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      onDeleted()
    },
  })

  const favoriteMut = useMutation({
    mutationFn: (fav: boolean) => toggleNoteFavorite(note.id, fav),
    onSuccess: (updated) => {
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      toast.success(updated.is_favorite ? "Added to favorites" : "Removed from favorites")
    },
    onError: () => {
      toast.error("Failed to update favorite")
    },
  })

  return (
    <div className="mb-4 flex break-inside-avoid flex-col gap-3 rounded-xl border border-hairline bg-raised p-4 sm:mb-6 sm:gap-4 sm:p-6">
      <div className="flex items-center gap-1 text-caption text-ink-2">
        {note.document_id && <FileText aria-hidden size={12} />}
        <span className="flex-1 truncate">{relativeDate(note.updated_at)}</span>
        {note.group_name && (
          <span className="rounded-full bg-sunken px-2 py-0.5">{note.group_name}</span>
        )}
        <IconButton
          label={note.is_favorite ? "Remove from favorites" : "Add to favorites"}
          aria-pressed={Boolean(note.is_favorite)}
          onClick={(e) => {
            e.stopPropagation()
            favoriteMut.mutate(!note.is_favorite)
          }}
          className={cn(CARD_ICON, note.is_favorite ? "text-caution" : "text-ink-3 hover:text-caution")}
        >
          <Star className={cn(note.is_favorite && "fill-current")} />
        </IconButton>
        {canPublishBlog && (
          <Button onClick={(e) => { e.stopPropagation(); setPublishKind("blog") }} title="Publish as blog" className={PUBLISH}>
            <Newspaper aria-hidden />
            Blog
          </Button>
        )}
        {canPublishThoughts && (
          <Button onClick={(e) => { e.stopPropagation(); setPublishKind("thoughts") }} title="Publish as thought" className={PUBLISH}>
            <Feather aria-hidden />
            Thought
          </Button>
        )}
        <IconButton label="Download Markdown" onClick={(e) => { e.stopPropagation(); void downloadNoteMarkdown(note.id) }} className={CARD_ICON}>
          <Download />
        </IconButton>
        <IconButton label="Edit" onClick={() => { onEdit(); setConfirming(false) }} className={CARD_ICON}>
          <Pencil />
        </IconButton>
        <IconButton label="Delete" aria-expanded={confirming} onClick={() => setConfirming((v) => !v)} className={cn(CARD_ICON, "hover:text-danger")}>
          <Trash2 />
        </IconButton>
      </div>

      {confirming && (
        <div className="flex items-center gap-2 text-caption text-ink-2">
          <span>Delete this note?</span>
          <Button variant="danger" onClick={() => deleteMut.mutate()} disabled={deleteMut.isPending} className={SMALL}>
            Yes
          </Button>
          <Button onClick={() => setConfirming(false)} className={SMALL}>No</Button>
        </div>
      )}

      {/* Title (real, else first words) + summary/snippet — click to edit.
          Skip the body when it would just repeat a derived title, so an empty
          or title-only note doesn't reserve blank space. */}
      {!confirming && (() => {
        const realTitle = note.title?.trim()
        const cardTitle = realTitle || deriveTitle(note.content)
        // Prefer the generated summary; otherwise a plain-text snippet, shown
        // only when there's a real title (a derived title already conveys the
        // opening words). Plain text — not rendered markdown — keeps every card
        // a predictable height instead of blowing up on headings/math/diagrams.
        const summary = note.description?.trim()
        const bodyText = summary || (realTitle ? stripMarkdown(note.content).trim().slice(0, 200) : "")
        if (!cardTitle && !bodyText) return null
        return (
          <div className="cursor-pointer" onClick={onEdit}>
            {cardTitle && (
              <h3 className="mb-2 text-h3 font-semibold leading-snug text-ink-1">
                {cardTitle}
              </h3>
            )}
            {bodyText && (
              <p className="line-clamp-4 text-body leading-relaxed text-ink-2">{bodyText}</p>
            )}
          </div>
        )
      })()}

      {/* Source back-link — deep-links to the document section this note was created from */}
      {note.document_id && (
        <Button
          onClick={(e) => {
            e.stopPropagation()
            const params = new URLSearchParams({ doc: note.document_id! })
            // Both, when both were captured: the chunk marks the passage in a
            // view that renders chunk by chunk, and the section is what a prose
            // reader can be scrolled to. Sending only the chunk left a note
            // taken from prose opening at the top of the document.
            if (note.chunk_id) params.set("chunk_id", note.chunk_id)
            if (note.section_id) params.set("section_id", note.section_id)
            navigate(`/?${params.toString()}`)
          }}
          title="Open source document"
          className="h-7 gap-1.5 self-start px-2.5 text-caption [&_svg]:size-3"
        >
          <BookOpen aria-hidden />
          Go to source
        </Button>
      )}

      {/* Tags, breadcrumb style: the root in ink, /child muted */}
      {note.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {note.tags.map((t) => {
            const parts = t.split("/")
            return (
              <Button
                key={t}
                variant="ghost"
                onClick={(e) => { e.stopPropagation(); dispatchTagNavigate(t) }}
                title={`Filter by tag: ${t}`}
                className="h-6 gap-0.5 rounded-full bg-sunken px-2 text-caption font-normal [&_svg]:size-2.5"
              >
                <Tag aria-hidden className="text-ink-3" />
                <span className="text-ink-1">{parts[0]}</span>
                {parts.length > 1 && (
                  <span className="text-ink-2">{"/" + parts.slice(1).join("/")}</span>
                )}
              </Button>
            )
          })}
        </div>
      )}

      {/* Collection membership chips (plan 2E.5). Up to 2 + overflow;
          click jumps to the collection workspace. */}
      {note.collections && note.collections.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {note.collections.slice(0, 2).map((c) => (
            <Button
              key={c.id}
              onClick={(e) => {
                e.stopPropagation()
                navigate(`/collections/${c.id}`)
              }}
              title={`Open collection: ${c.name}`}
              className="h-6 gap-1 rounded-full px-2 text-caption font-normal text-ink-2"
            >
              <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: c.color }} />
              <span className="max-w-32 truncate">{c.name}</span>
            </Button>
          ))}
          {note.collections.length > 2 && (
            <span
              className="rounded-full bg-sunken px-2 py-0.5 text-caption text-ink-2"
              title={note.collections
                .slice(2)
                .map((c) => c.name)
                .join(", ")}
            >
              +{note.collections.length - 2}
            </span>
          )}
        </div>
      )}

      {publishKind && BlogPublishDialog && (
        <Suspense fallback={null}>
        <BlogPublishDialog
          open={!!publishKind}
          kind={publishKind}
          onClose={() => setPublishKind(null)}
          noteId={note.id}
          noteContent={note.content}
        />
        </Suspense>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main Notes page
// ---------------------------------------------------------------------------

type FilterState =
  | { type: "all" }
  | { type: "favorites" }
  | { type: "journal" }
  | { type: "blogs" }
  | { type: "tag"; name: string }

export default function NotesPage() {
  // No single note is focused at page level, so the time is the surface's. The
  // schema allows a null member for exactly this: attributing it to whichever
  // note happened to be open would be a guess reported as a measurement.
  useTimeOnTask("note", null)

  const [filter, setFilter] = useState<FilterState>({ type: "all" })
  const [isCreating, setIsCreating] = useState(false)
  const [showGenerateFlashcards, setShowGenerateFlashcards] = useState(false)
  const [showGapDetect, setShowGapDetect] = useState(false)
  const [showCreateCollection, setShowCreateCollection] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const searchInputRef = useRef<HTMLInputElement>(null)
  // The desktop webview has no find of its own, so Cmd+F goes to the search box (#635).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key !== "f" || e.defaultPrevented) return
      // An open dialog (the quick-note composer) owns the keyboard; the list is behind it.
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return
      const input = searchInputRef.current
      if (!input) return
      e.preventDefault()
      input.focus()
      input.select()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const [isClusterQueued, setIsClusterQueued] = useState(false)
  const [showOrgPlan, setShowOrgPlan] = useState(false)
  const debouncedQuery = useDebounce(searchQuery, 300)
  const qc = useQueryClient()
  const [mountTime] = useState(() => Date.now())
  const notesView = useAppStore((s) => s.notesView)
  const setNotesView = useAppStore((s) => s.setNotesView)
  const activeCollectionId = useAppStore((s) => s.activeCollectionId)
  const setActiveCollectionId = useAppStore((s) => s.setActiveCollectionId)
  const activeTag = useAppStore((s) => s.activeTag)
  const setActiveTag = useAppStore((s) => s.setActiveTag)
  const [browseOpen, setBrowseOpen] = useState(false)
  // The trees set the scope in the store; a pick in the phone sheet closes it. Adjusted during
  // render rather than in an effect, so the sheet never paints open over the new scope.
  const scopeKey = `${activeCollectionId ?? ""}|${activeTag ?? ""}`
  const [seenScope, setSeenScope] = useState(scopeKey)
  if (seenScope !== scopeKey) {
    setSeenScope(scopeKey)
    setBrowseOpen(false)
  }
  const notesDocumentId = useAppStore((s) => s.notesDocumentId)
  const setNotesDocumentId = useAppStore((s) => s.setNotesDocumentId)
  const notePreload = useAppStore((s) => s.notePreload)
  const setNotePreload = useAppStore((s) => s.setNotePreload)
  const navigate = useNavigate()
  const { canGoBack, backLabel, goBack } = useBackNavigation()

  useEffect(() => {
    logger.info("[Notes] mounted")
  }, [])

  // Creation opens the same full editor an existing note opens, so the two entry points
  // are not two different editors. The note itself is still created lazily, on first
  // content, by the autosaver behind /notes/new.
  const openNewNote = useCallback(() => {
    navigate(`/notes/${NEW_NOTE_ROUTE_ID}`, { state: { from: "/notes" } })
  }, [navigate])

  // S197: consume notePreload from store (set by gap analysis "Take a note" action)
  useEffect(() => {
    if (notePreload) {
      setIsCreating(true)
      // preload is consumed by QuickNoteComposer via props; clear store after opening
      // Use a microtask to ensure the sheet opens first
      queueMicrotask(() => setNotePreload(null))
    }
  }, [notePreload, setNotePreload])

  const { data: groups } = useQuery({
    queryKey: ["notes-groups"],
    queryFn: fetchGroups,
  })

  const { data: documents = [] } = useQuery({
    queryKey: ["notes-documents"],
    queryFn: fetchDocumentList,
    staleTime: 60_000,
  })

  // S165: Fetch tree to resolve ID to name in header
  const { data: tree } = useQuery({
    queryKey: ["collections-tree"],
    queryFn: () => fetchCollectionTree(),
    staleTime: 30_000,
  })

  const getCollectionName = (id: string) => {
    const found = tree ? flattenCollectionTree(tree).find((i) => i.id === id) : undefined
    return found ? found.name : id.slice(0, 8) + "..."
  }

  // activeTag from store takes precedence over sidebar filter tag
  const tagParam = activeTag ?? (filter.type === "tag" ? filter.name : undefined)
  // When a collection is active, clear tag params and use collection filter instead.
  const collectionParam = activeCollectionId ?? undefined
  const isFavorites = filter.type === "favorites" && !activeCollectionId && !activeTag

  const {
    data: notes,
    isLoading: notesLoading,
    isError: notesError,
    refetch,
  } = useQuery({
    queryKey: ["notes", tagParam, collectionParam, notesDocumentId, isFavorites],
    queryFn: () =>
      fetchNotes(
        notesDocumentId ?? undefined,
        tagParam,
        collectionParam,
        isFavorites ? true : undefined,
      ),
    staleTime: 30_000,
    gcTime: 60_000,
  })

  const {
    data: searchData,
    isLoading: searchLoading,
    isError: searchError,
    refetch: refetchSearch,
  } = useQuery({
    queryKey: ["notes-search", debouncedQuery],
    queryFn: () => fetchNoteSearch(debouncedQuery),
    enabled: debouncedQuery.trim().length > 0,
    staleTime: 10_000,
  })

  const isSearchMode = debouncedQuery.trim().length > 0

  const {
    data: clusterSuggestions = [],
    isLoading: clusterSuggestionsLoading,
    isError: clusterSuggestionsError,
    refetch: refetchClusterSuggestions,
  } = useQuery({
    queryKey: ["clusterSuggestions"],
    queryFn: fetchClusterSuggestions,
    staleTime: 30_000,
  })

  // S207: naming violations state
  const [namingViolations, setNamingViolations] = useState<NamingViolation[]>([])

  async function handleAutoOrganize() {
    setIsClusterQueued(true)
    try {
      // Fetch naming violations in parallel with clustering
      const [clusterResult, violations] = await Promise.all([
        postCluster(),
        fetchNamingViolations().catch(() => [] as NamingViolation[]),
      ])
      setNamingViolations(violations)

      if (clusterResult.cached) {
        // Already have pending suggestions -- show the plan immediately
        setIsClusterQueued(false)
        setShowOrgPlan(true)
        return
      }
      // Poll suggestions after a short delay to give clustering a head start
      setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ["clusterSuggestions"] }).then(() => {
          setIsClusterQueued(false)
          setShowOrgPlan(true)
        })
      }, 3000)
    } catch {
      toast.error("Failed to start auto-organize")
      setIsClusterQueued(false)
    }
  }

  const [summarizing, setSummarizing] = useState(false)
  async function handleGenerateSummaries() {
    setSummarizing(true)
    try {
      const { queued } = await backfillNoteDescriptions()
      toast.success(
        queued > 0
          ? `Summarizing ${queued} note${queued > 1 ? "s" : ""} in the background…`
          : "All note summaries are up to date",
      )
      // Surface results as the background job lands.
      for (const delay of [6000, 15000, 30000]) {
        setTimeout(() => void qc.invalidateQueries({ queryKey: ["notes"] }), delay)
      }
    } catch {
      toast.error("Failed to start summary generation")
    } finally {
      setSummarizing(false)
    }
  }

  // Individual accept/reject kept as API helpers (backward compat) but UI uses OrganizationPlanDialog

  useEffect(() => {
    if (!notesLoading) {
      const elapsed = Date.now() - mountTime
      logger.info("[Notes] loaded", { duration_ms: elapsed, itemCount: notes?.length ?? 0 })
    }
  }, [notesLoading, notes?.length])

  function handleRefetch() {
    void qc.invalidateQueries({ queryKey: ["notes"] })
    void qc.invalidateQueries({ queryKey: ["notes-groups"] })
    void qc.invalidateQueries({ queryKey: ["collections-tree"] })
  }

  async function handleConvertClipToNote(clip: Clip) {
    const docTitle = documents.find((d) => d.id === clip.document_id)?.title ?? clip.document_id
    try {
      await createNoteFromClip(clip, docTitle)
      void qc.invalidateQueries({ queryKey: ["notes"] })
      void qc.invalidateQueries({ queryKey: ["notes-groups"] })
      toast.success("Note created from clip")
    } catch {
      toast.error("Failed to create note")
    }
  }

  async function handleCreateFlashcardFromClip(clip: Clip) {
    const docTitle = documents.find((d) => d.id === clip.document_id)?.title ?? clip.document_id
    try {
      await createNoteFromClip(clip, docTitle)
      void qc.invalidateQueries({ queryKey: ["notes"] })
      toast.success("Note created from clip — select it in the dialog to generate flashcards")
      setShowGenerateFlashcards(true)
    } catch {
      // still open the dialog even if note creation fails
      setShowGenerateFlashcards(true)
    }
  }

  const noteList = isFavorites
    ? (notes ?? []).filter((n) => n.is_favorite)
    : (notes ?? [])

  const openNote = (id: string) =>
    navigate(`/notes/${id}`, { state: { from: "/notes" } })

  // Determine right panel content
  let panelContent: React.ReactNode

  if (filter.type === "journal") {
    panelContent = (
      <ReadingJournalTab
        documents={documents}
        onConvertToNote={(clip) => void handleConvertClipToNote(clip)}
        onCreateFlashcard={(clip) => void handleCreateFlashcardFromClip(clip)}
        navigate={navigate}
      />
    )
  } else if (filter.type === "blogs" && BlogsPanel) {
    panelContent = (
      <Suspense fallback={null}>
        <BlogsPanel />
      </Suspense>
    )
  } else if (isSearchMode) {
    if (searchLoading) {
      panelContent = (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full rounded-lg" />
          ))}
        </div>
      )
    } else if (searchError) {
      panelContent = (
        <Notice action={<Button onClick={() => void refetchSearch()}>Retry</Button>}>Search failed</Notice>
      )
    } else if (!searchData || searchData.results.length === 0) {
      panelContent = (
        <div className="flex flex-col items-center gap-3 py-20 text-center">
          <p className="text-body text-ink-2">No notes matching &ldquo;{debouncedQuery}&rdquo;</p>
        </div>
      )
    } else {
      // Render matches in the SAME masonry card grid (in FTS/semantic relevance
      // order) rather than a separate list, so search just filters the view.
      // Notes not present in the loaded list (e.g. outside an active filter) are
      // skipped since the card needs the full note object.
      const searchedNotes = searchData.results
        .map((result) => noteList.find((n) => n.id === result.note_id))
        .filter((n): n is (typeof noteList)[number] => Boolean(n))
      panelContent =
        searchedNotes.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-20 text-center">
            <p className="text-body text-ink-2">
              No notes matching &ldquo;{debouncedQuery}&rdquo;
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-6xl columns-1 gap-6 md:columns-2">
            {searchedNotes.map((note) => (
              <NoteCard
                key={note.id}
                note={note}
                onEdit={() => openNote(note.id)}
                onDeleted={handleRefetch}
              />
            ))}
          </div>
        )
    }
  } else if (notesLoading) {
    panelContent =
      notesView === "list" ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8 px-2" aria-label="Favorite" />
              <TableHead>Title</TableHead>
              <TableHead>Tags</TableHead>
              <TableHead>Group</TableHead>
              <TableHead>Created At</TableHead>
              <TableHead>Document</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: 3 }).map((_, i) => (
              <TableRow key={i}>
                <TableCell className="w-8 px-2"><Skeleton className="h-4 w-4" /></TableCell>
                <TableCell><Skeleton className="h-4 w-40" /></TableCell>
                <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                <TableCell><Skeleton className="h-4 w-8" /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      )
  } else if (notesError) {
    panelContent = (
      <Notice action={<Button onClick={() => void refetch()}>Retry</Button>}>Could not load notes</Notice>
    )
  } else if (noteList.length === 0) {
    panelContent = isFavorites ? (
      <EmptyState
        icon={Star}
        title="No favorite notes yet"
        hint="Star any note to keep it here."
        className="py-20"
      />
    ) : activeTag ? (
      <EmptyState
        icon={Tag}
        title={`No other notes tagged with ${activeTag}`}
        hint="Notes tagged with this tag will appear here."
        className="py-20"
      />
    ) : (
      <EmptyState
        icon={Network}
        title="No notes yet"
        className="py-20"
        action={
          <Button onClick={openNewNote}>
            <Plus aria-hidden />
            New note
          </Button>
        }
      />
    )
  } else if (notesView === "list") {
    // Build doc title lookup from already-fetched document list
    const docTitleMap = Object.fromEntries(documents.map((d) => [d.id, d.title]))

    panelContent = (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8 px-2" aria-label="Favorite" />
            <TableHead>Title</TableHead>
            <TableHead>Tags</TableHead>
            <TableHead>Group</TableHead>
            <TableHead>Created At</TableHead>
            <TableHead>Document</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {noteList.map((note) => (
            <TableRow
              key={note.id}
              className="cursor-pointer"
              onClick={() => openNote(note.id)}
              draggable
              onDragStart={(e) => e.dataTransfer.setData("text/plain", note.id)}
            >
              <TableCell className="w-8 px-2">
                <IconButton
                  label={note.is_favorite ? "Remove from favorites" : "Add to favorites"}
                  tooltip={false}
                  aria-pressed={Boolean(note.is_favorite)}
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleNoteFavorite(note.id, !note.is_favorite)
                      .then((updated) => {
                        void qc.invalidateQueries({ queryKey: ["notes"] })
                        void qc.invalidateQueries({ queryKey: ["notes-groups"] })
                        toast.success(updated.is_favorite ? "Added to favorites" : "Removed from favorites")
                      })
                      .catch(() => toast.error("Failed to update favorite"))
                  }}
                  className={cn(CARD_ICON, note.is_favorite ? "text-caution" : "text-ink-3 hover:text-caution")}
                >
                  <Star className={cn(note.is_favorite && "fill-current")} />
                </IconButton>
              </TableCell>
              <TableCell className="max-w-52 truncate font-medium text-ink-1">
                {note.title?.trim() || deriveTitle(note.content)}
              </TableCell>
              <TableCell className="text-caption">
                {note.tags.length > 0 ? (
                  <span className="flex flex-wrap gap-1">
                    {note.tags.map((t) => {
                      const parts = t.split("/")
                      return (
                        <Button
                          key={t}
                          variant="ghost"
                          onClick={(e) => { e.stopPropagation(); dispatchTagNavigate(t) }}
                          title={`Filter by tag: ${t}`}
                          className="h-auto whitespace-nowrap px-0 text-caption font-normal hover:bg-transparent hover:underline"
                        >
                          <span className="text-ink-1">{parts[0]}</span>
                          {parts.length > 1 && (
                            <span className="text-ink-2">{"/" + parts.slice(1).join("/")}</span>
                          )}
                        </Button>
                      )
                    })}
                  </span>
                ) : (
                  <span className="text-ink-3">—</span>
                )}
              </TableCell>
              <TableCell className="text-caption text-ink-2">
                {note.group_name ?? "—"}
              </TableCell>
              <TableCell className="text-caption text-ink-2">
                {formatDate(note.created_at)}
              </TableCell>
              <TableCell className="text-caption text-ink-2">
                {note.document_id ? (docTitleMap[note.document_id] ?? note.document_id) : "Standalone"}
              </TableCell>
              <TableCell>
                {/* The row is a mouse target; this is the keyboard's way in. */}
                <IconButton label="Edit" onClick={(e) => { e.stopPropagation(); openNote(note.id) }} className={CARD_ICON}>
                  <Pencil />
                </IconButton>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    )
  } else {
    panelContent = (
      <div className="mx-auto max-w-6xl columns-1 gap-6 md:columns-2">
        {noteList.map((note) => (
          <NoteCard
            key={note.id}
            note={note}
            onEdit={() => openNote(note.id)}
            onDeleted={handleRefetch}
          />
        ))}
      </div>
    )
  }

  const pickFilter = (next: FilterState) => {
    setFilter(next)
    setActiveCollectionId(null)
    setActiveTag(null)
    setBrowseOpen(false)
  }
  const noScope = !activeCollectionId && !activeTag

  // The filters and trees: a column beside the notes on a wide window, a sheet on a narrow one.
  const sidebar = (
      <>
        {canGoBack && (
          <Button variant="ghost" onClick={goBack} className="mb-1 h-7 justify-start gap-1.5 px-2 text-caption [&_svg]:size-3">
            <ArrowLeft aria-hidden />
            {backLabel}
          </Button>
        )}
        <SideNavItem
          active={filter.type === "all" && noScope}
          onClick={() => pickFilter({ type: "all" })}
          icon={<StickyNote aria-hidden />}
          label="All Notes"
          count={groups?.total_notes ?? noteList.length}
        />
        <SideNavItem
          active={filter.type === "favorites" && noScope}
          onClick={() => pickFilter({ type: "favorites" })}
          icon={<Star aria-hidden className="fill-current text-caution" />}
          label="Favorites"
          count={groups?.favorites_count ?? (notes ?? []).filter((n) => n.is_favorite).length}
        />
        <SideNavItem
          active={filter.type === "journal"}
          onClick={() => pickFilter({ type: "journal" })}
          icon={<BookOpen aria-hidden />}
          label="Reading Journal"
        />
        {BLOG && (
          <SideNavItem
            active={filter.type === "blogs"}
            onClick={() => pickFilter({ type: "blogs" })}
            icon={<Newspaper aria-hidden />}
            label="Blog & Thoughts"
          />
        )}

        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between px-1">
            <p className="lum-eyebrow px-2">Collections</p>
            <IconButton label="New collection" onClick={() => setShowCreateCollection(true)} className="size-6 [&_svg]:size-3.5">
              <Plus />
            </IconButton>
          </div>
          <CollectionTree contains="note" />
        </div>

        {/* Tags section */}
        <div className="mt-3">
          <div className="mb-1 flex items-center justify-between px-1">
            <p className="lum-eyebrow px-2">
              Tags
            </p>
          </div>
          <TagTree scope="note" />
        </div>

        {/* Suggested Collections summary + auto-organize trigger */}
        {(clusterSuggestions.length > 0 || isClusterQueued) && (
          <div className="mt-3">
            <div className="mb-1 flex items-center justify-between px-1">
              <p className="lum-eyebrow px-2">
                Suggested Collections
              </p>
              <IconButton
                label="Auto-organize notes into collections"
                onClick={() => void handleAutoOrganize()}
                disabled={isClusterQueued}
                className="size-6 [&_svg]:size-3.5"
              >
                {isClusterQueued ? <Loader2 className="animate-spin" /> : <Wand2 />}
              </IconButton>
            </div>
            {clusterSuggestionsLoading && (
              <div className="space-y-1.5 px-1">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-12 animate-pulse rounded-md bg-sunken" />
                ))}
              </div>
            )}
            {clusterSuggestionsError && (
              <Notice
                className="mx-1 px-2 py-1.5 text-caption"
                action={<Button onClick={() => void refetchClusterSuggestions()} className="h-6 px-2 text-caption">Retry</Button>}
              >
                Could not load suggestions.
              </Notice>
            )}
            {clusterSuggestions.length > 0 && !clusterSuggestionsLoading && (
              <Button
                onClick={() => { setShowOrgPlan(true); setBrowseOpen(false) }}
                className="h-auto w-full justify-start whitespace-normal p-2 text-left text-caption font-normal"
              >
                <span>
                  <span className="font-medium text-ink-1">
                    {clusterSuggestions.length} group{clusterSuggestions.length !== 1 ? "s" : ""} found
                  </span>
                  <span className="text-ink-2"> -- click to review plan</span>
                </span>
              </Button>
            )}
          </div>
        )}

        {/* Auto-organize button (always visible even when no suggestions) */}
        {clusterSuggestions.length === 0 && !isClusterQueued && (
          <div className="mt-3">
            <Button
              variant="ghost"
              onClick={() => void handleAutoOrganize()}
              title="Auto-organize notes into suggested collections"
              className="h-7 w-full justify-start gap-1 px-3 text-caption [&_svg]:size-3"
            >
              <Wand2 aria-hidden />
              Auto-organize
            </Button>
          </div>
        )}
      </>
  )

  return (
    <div className="flex h-full overflow-hidden">
      <aside className="hidden w-72 shrink-0 flex-col gap-1 overflow-auto border-r border-hairline p-4 sm:flex">
        {sidebar}
      </aside>
      <Sheet open={browseOpen} onOpenChange={setBrowseOpen}>
        <SheetContent side="left" className="flex w-80 max-w-[85vw] flex-col gap-1 overflow-y-auto bg-rail p-4 pt-12">
          <SheetTitle className="sr-only">Browse notes</SheetTitle>
          {sidebar}
        </SheetContent>
      </Sheet>

        {/* Outside the sidebar, which renders twice (column and sheet). */}
        <OrganizationPlanDialog
          open={showOrgPlan}
          onOpenChange={setShowOrgPlan}
          suggestions={clusterSuggestions}
          namingViolations={namingViolations}
          onApplied={() => {
            void qc.invalidateQueries({ queryKey: ["clusterSuggestions"] })
            void qc.invalidateQueries({ queryKey: ["collections"] })
            void qc.invalidateQueries({ queryKey: ["collections-tree"] })
            void qc.invalidateQueries({ queryKey: ["tags"] })
            void qc.invalidateQueries({ queryKey: ["notes"] })
            void qc.invalidateQueries({ queryKey: ["notes-groups"] })
            toast.success("Organization plan applied")
          }}
          onNamingFixesApplied={(result) => {
            const parts: string[] = []
            if (result.tags_renamed > 0) parts.push(`Renamed ${result.tags_renamed} tag${result.tags_renamed !== 1 ? "s" : ""}`)
            if (result.tags_merged > 0) parts.push(`Merged ${result.tags_merged} tag${result.tags_merged !== 1 ? "s" : ""}`)
            if (result.collections_renamed > 0) parts.push(`Renamed ${result.collections_renamed} collection${result.collections_renamed !== 1 ? "s" : ""}`)
            if (parts.length > 0) toast.success(parts.join(". "))
          }}
          onDismissed={() => {
            void qc.invalidateQueries({ queryKey: ["clusterSuggestions"] })
          }}
        />

      {/* Right panel */}
      <div className="min-w-0 flex-1 overflow-auto p-4 sm:p-6">
        {/* Panel header with view toggle + button */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Button onClick={() => setBrowseOpen(true)} className="gap-1.5 sm:hidden">
            <PanelLeftOpen aria-hidden />
            Browse
          </Button>
          <h2 className="text-title font-semibold text-ink-1">
            {notesDocumentId
              ? `Document: ${documents.find((d) => d.id === notesDocumentId)?.title ?? "..."}`
              : activeCollectionId
                ? `Collection: ${getCollectionName(activeCollectionId)}`
                : activeTag
                  ? `Tag: #${activeTag}`
                  : filter.type === "all"
                    ? "All Notes"
                    : filter.type === "favorites"
                      ? "Favorite Notes"
                    : filter.type === "journal"
                      ? "Reading Journal"
                    : filter.type === "blogs"
                      ? "Blog & Thoughts"
                      : `#${filter.name}`}
          </h2>
          {notesDocumentId && (
            <Chip selected onClick={() => setNotesDocumentId(null)} className="h-6 px-2.5 text-caption">
              Clear document filter
              <X aria-hidden />
            </Chip>
          )}
          {filter.type !== "journal" && (
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative min-w-0 flex-1 sm:flex-none">
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search notes..."
                  aria-label="Search notes"
                  className="h-8 w-full rounded-md border border-hairline bg-raised px-3 pr-7 text-ui text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus sm:w-48"
                />
                {searchQuery && (
                  <IconButton
                    label="Clear search"
                    tooltip={false}
                    onClick={() => setSearchQuery("")}
                    className="absolute right-1 top-1/2 size-6 -translate-y-1/2 [&_svg]:size-3"
                  >
                    <X />
                  </IconButton>
                )}
              </div>
              <ViewToggle value={notesView} onChange={setNotesView} />
              {/* Bulk tools stay on the wide layout; a phone screen reads and writes notes. */}
              <Button onClick={() => setShowGapDetect(true)} title="Compare notes with a book to find gaps" className={BULK}>
                Compare with Book
              </Button>
              <Button onClick={() => setShowGenerateFlashcards(true)} title="Generate flashcards from notes" className={BULK}>
                Generate Flashcards
              </Button>
              <Button
                onClick={() => void handleGenerateSummaries()}
                disabled={summarizing}
                title="Generate card summaries for notes missing one"
                className={cn(BULK, "gap-1")}
              >
                {summarizing ? <Loader2 aria-hidden className="animate-spin" /> : <Wand2 aria-hidden />}
                Generate Summaries
              </Button>
              <Button variant="primary" onClick={openNewNote} title="New note" className="gap-1">
                <Plus aria-hidden />
                New
              </Button>
            </div>
          )}
        </div>

        {panelContent}
      </div>

      {/* QuickNoteComposer — creation only; existing notes open at /notes/:id */}
      <QuickNoteComposer
        open={isCreating}
        initialContent={notePreload?.content}
        initialCollectionId={notePreload?.collectionId ?? activeCollectionId ?? undefined}
        onClose={() => setIsCreating(false)}
        onSaved={() => {
          void qc.invalidateQueries({ queryKey: ["notes"] })
          void qc.invalidateQueries({ queryKey: ["notes-groups"] })
          void qc.invalidateQueries({ queryKey: ["collections-tree"] })
        }}
      />

      {/* GenerateFlashcardsDialog */}
      <GenerateFlashcardsDialog
        open={showGenerateFlashcards}
        onClose={() => setShowGenerateFlashcards(false)}
        availableTags={(groups?.tags ?? []).map((t) => t.name)}
      />

      {/* GapDetectDialog */}
      <GapDetectDialog
        open={showGapDetect}
        onClose={() => setShowGapDetect(false)}
      />

      {/* CreateCollectionDialog */}
      <CreateCollectionDialog
        open={showCreateCollection}
        onClose={() => setShowCreateCollection(false)}
      />
    </div>
  )
}
