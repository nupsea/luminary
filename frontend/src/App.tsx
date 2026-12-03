import {
  QueryClientProvider,
  useIsFetching,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { QueryKey } from "@tanstack/react-query"
import { Activity, AlertTriangle, BookOpen, Info, MessageSquare, Network, BarChart2, StickyNote, TrendingUp, Wrench, X, Sun, Moon, ClipboardCheck } from "lucide-react"
import { LuminaryGlyph } from "./components/icons/LuminaryGlyph"
import { HostSupportBanner } from "@/components/HostSupportBanner"
import { useHostVerdict } from "@/hooks/useHostVerdict"
import { localModelNotice } from "@/lib/engineModes"
import { RouteErrorBoundary } from "@/components/RouteErrorBoundary"
import { UploadDialog } from "@/components/library/UploadDialog"
import { WindowDropZone } from "@/components/library/WindowDropZone"
import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { BrowserRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { cn } from "./lib/utils"
import { getHomeRedirectTarget } from "./lib/homeRedirect"
import { isTypingTarget } from "./lib/keyboard"
import { toggleTheme } from "./lib/theme"
import { useAppStore } from "./store"
import { InstallComponentButton } from "@/components/setup/InstallComponentButton"
import { SetupGate } from "@/components/setup/SetupGate"
import { LUMINARY_MODE, navTabs, routedSurfaces, isSurfaceVisible } from "./lib/surfaceManifest"
import type { Surface } from "./lib/surfaceManifest"
import { logger } from "./lib/logger"
import { createQueryClient } from "./lib/queryClient"
import { LLMModeBadge, SettingsDrawer } from "./components/SettingsDrawer"
import { StreakXPWidget } from "./components/StreakXPWidget"
import { SearchDialog } from "./components/SearchDialog"
import { StudyLauncher } from "./components/StudyLauncher"
import { IconButton } from "./components/ui/button"
import { Skeleton } from "./components/ui/skeleton"
import { Toaster } from "./components/ui/toaster"
import { useReviewNotification } from "./hooks/useReviewNotification"
import { LibrarySwitcher } from "./components/libraries/LibrarySwitcher"
import { usePanelZoomShortcut } from "./hooks/usePanelZoomShortcut"
import { IngestionTrackerProvider } from "./hooks/IngestionTrackerProvider"
import { EnrichmentStatus } from "./components/EnrichmentStatus"
import { IngestionProgressPills } from "./components/IngestionProgressPills"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog"
// All pages are lazy-loaded to reduce the initial bundle and improve tab-switch
// performance. Keyed by their manifest `frontend.component` path so the router
// and nav rail can be generated from surface-manifest.json.
const Chat = lazy(() => import("@/pages/Chat"))
const Learning = lazy(() => import("@/pages/Learning"))
const Notes = lazy(() => import("@/pages/Notes"))
const Study = lazy(() => import("@/pages/Study"))
const Viz = lazy(() => import("@/pages/Viz"))

const FocusTimerPill = lazy(() =>
  import("./components/FocusTimerPill").then((m) => ({ default: m.FocusTimerPill })),
)
const Quality = lazy(() => import("@/pages/Quality"))
const Progress = lazy(() => import("@/pages/Progress"))
const Admin = lazy(() => import("@/pages/Admin"))
const Monitoring = lazy(() => import("@/pages/Monitoring"))
const CollectionWorkspace = lazy(() => import("@/pages/CollectionWorkspace"))
const NotePage = lazy(() => import("@/pages/Notes/NotePage"))
const DocumentOverview = lazy(() => import("@/pages/DocumentOverview"))
const Hub = lazy(() => import("@/pages/Hub"))
// Every primitive in every state, for review and the snapshot sweep. Dev builds only.
const DesignGallery = import.meta.env.DEV ? lazy(() => import("@/dev/DesignGallery")) : null

type LazyPage = React.LazyExoticComponent<React.ComponentType<unknown>>

const COMPONENT_REGISTRY: Record<string, LazyPage> = {
  "pages/Hub": Hub,
  "pages/Learning": Learning,
  "pages/Notes": Notes,
  "pages/Study": Study,
  "pages/Chat": Chat,
  "pages/Viz": Viz,
  "pages/Progress": Progress,
  "pages/CollectionWorkspace": CollectionWorkspace,
  "pages/Notes/NotePage": NotePage,
  "pages/DocumentOverview": DocumentOverview,
  "pages/Quality": Quality,
  "pages/Admin": Admin,
  "pages/Monitoring": Monitoring,
}

type IconComponent = React.ComponentType<{ size?: number; className?: string }>

const ICONS: Record<string, IconComponent> = {
  luminary_hub: LuminaryGlyph,
  library: BookOpen,
  notes: StickyNote,
  study: BarChart2,
  ask: MessageSquare,
  map: Network,
  progress: TrendingUp,
  quality_dashboard: ClipboardCheck,
  admin: Wrench,
  monitoring: Activity,
}

import { apiGet } from "@/lib/apiClient"

const prefetchDocuments = (): Promise<unknown> =>
  apiGet("/documents", { sort: "newest", page: 1, page_size: 20 })

const prefetchLLMSettings = (): Promise<unknown> => apiGet("/settings/llm")

const prefetchDueCards = (): Promise<unknown> => apiGet("/study/due")

const prefetchProgressData = (): Promise<unknown> => apiGet("/study/due-count")

const prefetchHomeOverview = (): Promise<unknown> => apiGet("/home/overview")

interface PrefetchDef {
  key: QueryKey
  fn: () => Promise<unknown>
}

const PREFETCH: Record<string, PrefetchDef> = {
  luminary_hub: { key: ["home-overview"], fn: prefetchHomeOverview },
  library: { key: ["documents", undefined, null, "newest", 1, 20], fn: prefetchDocuments },
  study: { key: ["study-due"], fn: prefetchDueCards },
  ask: { key: ["llm-settings"], fn: prefetchLLMSettings },
  progress: { key: ["study-due"], fn: prefetchProgressData },
}

const queryClient = createQueryClient()

// Global top-of-page loading bar

function GlobalLoadingBar() {
  const isFetching = useIsFetching({
    predicate: (query) => {
      // Exclude slow background queries from showing the loading bar
      const key = query.queryKey[0] as string
      if (key === "chat-suggestions" || key === "chat-suggestions-cached") return false
      return true
    },
  })

  useEffect(() => {
    logger.debug("[Loading bar]", { fetchingCount: isFetching })
  }, [isFetching])

  if (isFetching === 0) return null

  return (
    <div className="fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden bg-primary/20">
      <div
        className="h-full bg-primary"
        style={{ animation: "loading-bar 1.2s ease-in-out infinite" }}
      />
    </div>
  )
}

// Page skeleton (Suspense fallback for lazy routes)

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-6">
      <Skeleton className="h-8 w-48" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-28 w-full" />
        ))}
      </div>
    </div>
  )
}

// Sidebar with hover-prefetch. Tabs are manifest-driven; `mainTabs` are the
// learner-facing rail and `devTabs` are demoted to small icons at the bottom.
function Sidebar({ mainTabs, devTabs }: { mainTabs: Surface[]; devTabs: Surface[] }) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const qc = useQueryClient()

  async function handleHoverPrefetch(prefetchKey: QueryKey, prefetchFn: () => Promise<unknown>) {
    const existing = qc.getQueryData(prefetchKey)
    if (existing !== undefined) {
      logger.debug("[Prefetch] hit", { key: String(prefetchKey[0]) })
      return
    }
    logger.info("[Prefetch] fetching", { key: String(prefetchKey[0]) })
    try {
      await qc.prefetchQuery({
        queryKey: prefetchKey,
        queryFn: prefetchFn,
        staleTime: 60_000,
      })
    } catch (e: unknown) {
      logger.warn("[Prefetch] failed", { key: String(prefetchKey[0]), error: String(e) })
    }
  }

  return (
    <>
      {/* Below sm the rail is a bottom tab bar: the learner tabs and settings only. Dev surfaces,
          the streak, enrichment, theme and About are desk furniture and stay on the wide rail. */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 flex-row items-center justify-around border-t border-border/50 bg-sidebar sm:static sm:h-full sm:w-[4.5rem] sm:flex-col sm:justify-start sm:gap-1 sm:border-r sm:border-t-0 sm:bg-gradient-to-b sm:from-sidebar sm:via-sidebar sm:to-primary/5 sm:py-4">
        <div className="hidden sm:block">
          <LibrarySwitcher />
        </div>
        {mainTabs.map((s) => {
          const to = s.frontend!.route!
          const Icon = ICONS[s.id] ?? BookOpen
          const label = s.labels.en
          const prefetch = PREFETCH[s.id]
          return (
            <NavLink
              key={s.id}
              to={to}
              end={to === "/" || to === "/library"}
              className={({ isActive }) =>
                cn(
                  "relative flex h-12 w-12 flex-col items-center justify-center gap-0.5 rounded-xl text-sidebar-foreground/60 transition-all duration-200 hover:bg-accent hover:text-sidebar-foreground group sm:h-14 sm:w-14",
                  isActive && "bg-accent text-sidebar-foreground",
                )
              }
              title={label}
              onMouseEnter={() => {
                if (prefetch) void handleHoverPrefetch(prefetch.key, prefetch.fn)
              }}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span className="absolute left-0 top-1/2 hidden h-7 w-1 -translate-y-1/2 rounded-r-full bg-primary transition-all sm:block" />
                  )}
                  <Icon size={18} className={cn("transition-colors", isActive && "text-primary")} />
                  <span className={cn("text-eyebrow font-medium tracking-normal", isActive ? "text-foreground" : "text-sidebar-foreground/50 group-hover:text-sidebar-foreground/80")}>
                    {label}
                  </span>
                </>
              )}
            </NavLink>
          )
        })}
        {/* Streak & XP widget */}
        <div className="mb-2 mt-auto hidden flex-col items-center gap-3 sm:flex">
          <EnrichmentStatus />
          <StreakXPWidget />
        </div>
        <div className="flex flex-col items-center gap-2">
          <div className="hidden flex-col items-center gap-2 sm:flex">
          {/* Dev-rail surfaces (Quality/Admin/Monitoring) sit as small icons below
              the learner rail. They only ship in full mode — public builds shed
              them from the manifest entirely, so no link or route exists. */}
          {devTabs.map((s) => {
            const Icon = ICONS[s.id] ?? Wrench
            return (
              <NavLink
                key={s.id}
                to={s.frontend!.route!}
                title={`${s.labels.en} (dev)`}
                className={({ isActive }) =>
                  cn(
                    "flex h-8 w-8 items-center justify-center rounded-md text-sidebar-foreground/40 transition-colors hover:bg-accent hover:text-sidebar-foreground",
                    isActive && "bg-accent text-sidebar-foreground",
                  )
                }
              >
                <Icon size={14} />
              </NavLink>
            )
          })}
          </div>
          <LLMModeBadge onClick={() => setSettingsOpen(true)} />
          <div className="hidden flex-col items-center gap-2 sm:flex">
            {/* Dark mode toggle — persists via lib/theme so it survives reloads. */}
            <IconButton label="Toggle dark mode" onClick={() => toggleTheme()} className="[&_svg]:size-3.5">
              <Sun className="dark:hidden" />
              <Moon className="hidden dark:block" />
            </IconButton>
            <AboutButton />
          </div>
        </div>
      </nav>
      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  )
}

// About dialog — version + mode info for the end user.

const MODE_META: Record<string, { label: string; color: string; description: string }> = {
  full: {
    label: "full",
    color: "bg-info-soft text-info-fg",
    description: "Every feature enabled, including the Map, quality tools, and admin panels.",
  },
  public: {
    label: "public",
    color: "bg-positive-soft text-positive-fg",
    description: "Stable, minimal install — only learner-facing surfaces.",
  },
}

function AboutButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton label="About Luminary" onClick={() => setOpen(true)} className="[&_svg]:size-3.5">
        <Info />
      </IconButton>
      <AboutDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data } = useQuery<{ version: string; status: string }>({
    queryKey: ["health"],
    queryFn: () => apiGet("/health"),
    enabled: open,
    staleTime: 60_000,
  })
  const meta = MODE_META[LUMINARY_MODE] ?? MODE_META.public
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LuminaryGlyph size={18} className="text-primary" />
            Luminary
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 pt-1 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Version</span>
            <span className="font-medium">{data?.version ?? "—"}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Mode</span>
            <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", meta.color)}>
              {meta.label}
            </span>
          </div>
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {meta.description}
          </p>
          <p className="text-xs text-muted-foreground">
            Local-first knowledge and learning assistant. Your documents, notes, and review history
            stay on your machine.
          </p>
          <p className="text-xs text-muted-foreground">
            Everything lives in a local <code className="font-mono">.luminary</code> folder — copy it
            to back up or move to a new machine.
          </p>
          {/* AGPL-3.0 section 13: a user over the network is offered the source too (#378). */}
          <p className="text-xs text-muted-foreground">
            Luminary's code is Apache-2.0. The app includes PyMuPDF and ebooklib, which are AGPL-3.0,
            so as distributed it is licensed under AGPL-3.0.{" "}
            {data?.version && (
              <a
                href={`https://github.com/nupsea/luminary/tree/v${data.version}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                Source code for {data.version}
              </a>
            )}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// The Luminary home hub (2E.7). Legacy deep-link query params (?doc,
// ?section_id, ?chunk_id, ?page, ?tag) hitting / forward to /library so
// existing bookmarks keep working; otherwise the hub renders.
function HomeRoute() {
  const { search } = useLocation()
  const target = getHomeRedirectTarget(search)
  if (target) return <Navigate to={target} replace />
  return (
    <RouteErrorBoundary>
      <Suspense fallback={<PageSkeleton />}>
        <Hub />
      </Suspense>
    </RouteErrorBoundary>
  )
}

// Self-healing 404. A stale bookmark into a surface this bundle doesn't ship
// (or a truly unknown URL) redirects home rather than showing a dead route.
function NotFoundRedirect() {
  const { pathname } = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    navigate("/", { replace: true })
  }, [pathname, navigate])

  return <PageSkeleton />
}

// App shell with startup prefetch

function AppShell() {
  const [searchOpen, setSearchOpen] = useState(false)
  const uploadDialogOpen = useAppStore((s) => s.uploadDialogOpen)
  const closeUploadDialog = useAppStore((s) => s.closeUploadDialog)
  const [ollamaWarningDismissed, setOllamaWarningDismissed] = useState(false)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const setActiveTag = useAppStore((s) => s.setActiveTag)
  const setActiveDocument = useAppStore((s) => s.setActiveDocument)
  const setNotePreload = useAppStore((s) => s.setNotePreload)

  const mainTabs = useMemo(() => navTabs().filter((s) => s.rail !== "dev"), [])
  const devTabs = useMemo(() => navTabs().filter((s) => s.rail === "dev"), [])
  const routes = useMemo(() => routedSurfaces(), [])
  const pomodoroVisible = isSurfaceVisible("pomodoro")

  // Surface a global warning when Ollama is unreachable in private mode
  const { data: llmData } = useQuery<{
    processing_mode: string
    mode: string
    ollama_reachable?: boolean
  }>({
    queryKey: ["llm-settings"],
    queryFn: prefetchLLMSettings as () => Promise<{
      processing_mode: string
      mode: string
      ollama_reachable?: boolean
    }>,
    staleTime: 30_000,
  })
  const modelNotice = localModelNotice(llmData, useHostVerdict())
  const ollamaUnavailable = modelNotice !== null
  const ollamaModelMissing = modelNotice === "model-missing"
  // Reset dismissed state when Ollama comes back online
  useEffect(() => {
    if (!ollamaUnavailable) setOllamaWarningDismissed(false)
  }, [ollamaUnavailable])

  // review reminder notifications
  useReviewNotification()

  // global per-panel font zoom shortcut (Cmd/Ctrl + / - / 0)
  usePanelZoomShortcut()

  // cross-tab navigation from tag graph node click or tag chip click
  useEffect(() => {
    function onLuminaryNavigate(e: Event) {
      const detail = (e as CustomEvent<{
        tab: string
        tagFilter?: string
        filter?: { tag?: string }
        documentId?: string
        prefilledContent?: string
        collectionId?: string
      }>).detail
      const fromState = { state: { from: window.location.pathname } }
      if (detail.tab === "notes") {
        // prefilled note from gap analysis "Take a note" action
        if (detail.prefilledContent) {
          setNotePreload({ content: detail.prefilledContent, collectionId: detail.collectionId })
        }
        // Support both legacy shape (detail.tagFilter) and new shape (detail.filter.tag)
        const tagPath = detail.filter?.tag ?? detail.tagFilter ?? null
        setActiveTag(tagPath)
        navigate("/notes", fromState)
      } else if (detail.tab === "learning") {
        // source document subtitle click from the note page
        const target = detail.documentId ? `/library?doc=${detail.documentId}` : "/library"
        navigate(target, fromState)
      } else if (detail.tab === "chat") {
        // document action menu -> Chat about this
        // Store updates (chatSelectedDocId, chatScope) happen at dispatch site
        navigate("/chat", fromState)
      } else if (detail.tab === "study") {
        // cards due pill or document action menu
        if (detail.documentId) setActiveDocument(detail.documentId)
        navigate("/study", fromState)
      } else if (detail.tab === "viz") {
        // document action menu -> View in graph
        if (detail.documentId) setActiveDocument(detail.documentId)
        navigate("/viz", fromState)
      } else if (detail.tab === "progress") {
        // avg mastery pill click from LibraryStatsBar
        navigate("/progress", fromState)
      }
    }
    window.addEventListener("luminary:navigate", onLuminaryNavigate)
    return () => window.removeEventListener("luminary:navigate", onLuminaryNavigate)
  }, [navigate, setActiveTag, setActiveDocument, setNotePreload])

  // Startup prefetch: documents list + LLM settings
  useEffect(() => {
    const docsKey: QueryKey = ["documents", undefined, null, "newest", 1, 20]
    const llmKey: QueryKey = ["llm-settings"]

    if (qc.getQueryData(docsKey) !== undefined) {
      logger.debug("[Prefetch] hit", { key: "documents" })
    } else {
      logger.info("[Prefetch] fetching", { key: "documents" })
      void qc.prefetchQuery({
        queryKey: docsKey,
        queryFn: prefetchDocuments,
        staleTime: 60_000,
      }).catch((e: unknown) => {
        logger.warn("[Prefetch] failed", { key: "documents", error: String(e) })
      })
    }

    if (qc.getQueryData(llmKey) !== undefined) {
      logger.debug("[Prefetch] hit", { key: "llm-settings" })
    } else {
      logger.info("[Prefetch] fetching", { key: "llm-settings" })
      void qc.prefetchQuery({
        queryKey: llmKey,
        queryFn: prefetchLLMSettings,
        staleTime: 60_000,
      }).catch((e: unknown) => {
        logger.warn("[Prefetch] failed", { key: "llm-settings", error: String(e) })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key === "k") {
        e.preventDefault()
        setSearchOpen((prev) => !prev)
        return
      }
      // 2C.1: ⌘+1..6 jumps to nav tabs. Skip when typing in an input so
      // a numeric keystroke inside a search field doesn't navigate.
      if (mod && !e.shiftKey && /^[1-6]$/.test(e.key) && !isTypingTarget(e.target)) {
        const idx = parseInt(e.key, 10) - 1
        const item = mainTabs[idx]
        if (item?.frontend?.route) {
          e.preventDefault()
          navigate(item.frontend.route)
        }
        return
      }
      // 2C.2: ⌘+Shift+N opens the global capture-note flow with the
      // currently-active doc preloaded as the source. ⌘+N is reserved
      // by browsers for "new window," so we add Shift.
      if (mod && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault()
        const { activeDocumentId, setNotesDocumentId, setNotePreload } = useAppStore.getState()
        setNotesDocumentId(activeDocumentId)
        setNotePreload({ content: "" })
        navigate("/notes", { state: { from: window.location.pathname } })
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [navigate, mainTabs])

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background">
      <Sidebar mainTabs={mainTabs} devTabs={devTabs} />
      {/* A column, not a block: anything that renders above the route -- the model
          warning, the focus pill -- takes height from the page rather than pushing
          the bottom of it out of view. A page sizing itself with `h-full` reads
          100% of this element, so under a block box it measured the whole viewport
          while starting below a banner, and the strip that fell off the end was
          the docked panel's footer: its mic, Open full note and Done. */}
      <main className="relative flex h-full min-h-0 flex-1 flex-col overflow-auto pb-14 animate-[fadeIn_0.2s_ease-out] sm:pb-0">
        {/* Above the Ollama warning: on a host that cannot run a local model at
            all, "Ollama is unavailable" is a symptom and this is the cause.
            Both describe the machine running the models, so a narrow window, where
            they would fill the screen, leaves them to Settings. */}
        <div className="hidden sm:contents">
          <HostSupportBanner />
        </div>
        {ollamaUnavailable && !ollamaWarningDismissed && (
          <div className="mx-4 mt-2 hidden shrink-0 items-center gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-caption text-caution-fg sm:flex">
            <AlertTriangle size={14} className="shrink-0" />
            <span className="flex flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              {ollamaModelMissing ? (
                <>
                  <span>Chat, teach-back and flashcard generation need a local model.</span>
                  <InstallComponentButton componentId="chat_model" />
                </>
              ) : (
                <span>
                  The local model server is not responding, so chat, teach-back and flashcard
                  generation are unavailable. Reopening Luminary usually restarts it.
                </span>
              )}
            </span>
            <IconButton
              label="Dismiss"
              tooltip={false}
              onClick={() => setOllamaWarningDismissed(true)}
              className="size-6 text-caution-fg hover:bg-transparent hover:text-ink-1 [&_svg]:size-3.5"
            >
              <X />
            </IconButton>
          </div>
        )}
        {/* Focus timer pill (app-wide), only when pomodoro is visible */}
        {pomodoroVisible && (
          <div className="hidden shrink-0 items-center justify-end gap-2 px-4 pt-3 sm:flex">
            <Suspense fallback={null}>
              <FocusTimerPill />
            </Suspense>
          </div>
        )}
        {/* `h-full` on a page resolves against this box, which is what is left
            after the banners above it -- not against the whole viewport. */}
        <div className="min-h-0 flex-1">
        <Routes>
          {routes.map((s) => {
            const route = s.frontend!.route!
            if (route === "/") return <Route key={s.id} path="/" element={<HomeRoute />} />
            const Comp = COMPONENT_REGISTRY[s.frontend!.component ?? ""]
            if (!Comp) {
              logger.warn("[Routes] no component registered", { id: s.id, component: s.frontend?.component })
              return null
            }
            return (
              <Route
                key={s.id}
                path={route}
                element={
                  <RouteErrorBoundary>
                    <Suspense fallback={<PageSkeleton />}><Comp /></Suspense>
                  </RouteErrorBoundary>
                }
              />
            )
          })}
          {LUMINARY_MODE === "full" && <Route path="/evals" element={<Navigate to="/quality" replace />} />}
          {DesignGallery && (
            <Route path="/design" element={<Suspense fallback={null}><DesignGallery /></Suspense>} />
          )}
          <Route path="*" element={<NotFoundRedirect />} />
        </Routes>
        </div>
      </main>

      <SearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} />
      <StudyLauncher />
      {/* Mounted once, above every page: a file can be dropped on any surface,
          and the dialog it opens must exist wherever that happens. */}
      <WindowDropZone />
      <UploadDialog open={uploadDialogOpen} onClose={closeUploadDialog} />
    </div>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      {/* Above the router: on a cold install the backend is still coming up, and
          the shell would otherwise render against an API that cannot answer. */}
      <SetupGate>
        <IngestionTrackerProvider>
          <GlobalLoadingBar />
          <BrowserRouter>
            <AppShell />
          </BrowserRouter>
          {/* Clear of the nav rail: it is w-[4.5rem] and unconditional, so a
              bottom-left overlay at left-5 sits on top of the streak widget,
              the dev icons and the settings controls at the foot of it. */}
          <div className="pointer-events-none fixed bottom-16 left-4 z-40 flex flex-col gap-3 sm:bottom-5 sm:left-24">
            <IngestionProgressPills />
          </div>
          <Toaster />
        </IngestionTrackerProvider>
      </SetupGate>
    </QueryClientProvider>
  )
}

export default App
