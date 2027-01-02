import { useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, Upload, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import { apiGet, apiPost } from "@/lib/apiClient"
import type { CollectionTreeItem } from "@/lib/collectionUtils"
import { logger } from "@/lib/logger"
import { Button, IconButton } from "@/components/ui/button"
import { Chip } from "@/components/ui/chip"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Notice } from "@/components/ui/notice"
import { Progress } from "@/components/ui/progress"
import { SegmentedControl } from "@/components/ui/segmented-control"

const FIELD = "w-full rounded-md border border-hairline bg-raised px-3 py-2 text-body text-ink-1 placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-focus"
const LABEL = "mb-1 block text-body font-medium text-ink-1"

import {
  type UploadKind,
  submitFile,
  detectFileType,
  submitKindleFile,
  savedFromUrl,
  submitUrl,
} from "@/lib/ingestionApi"
import { useIngestionJob, useIngestionTracker } from "@/hooks/ingestionTrackerCore"
import { capabilityOf, useCapabilities } from "@/hooks/useSetup"
import type { CapabilityKey } from "@/lib/setupApi"
import {
  CONNECTORS_KEY,
  type Connector,
  type ConnectorPreview,
  type Picks,
  connectorForUrl,
  defaultPicks,
  fieldValues,
  ingestLink,
  listConnectors,
  pickInput,
  previewLink,
  signInRequiredFor,
} from "@/lib/connectorsApi"
import { ConnectorConnectModal } from "@/components/library/ConnectorConnectModal"
import { ConnectorLinkPanel } from "@/components/library/ConnectorLinkPanel"

import {
  type Rejection,
  acceptedExtensions,
  describeRejection,
  kindFromFilename,
  toPickerValue,

  isKindleClippings,
} from "@/lib/uploadFileTypes"
import { ComponentsRequiredError, detailFromError } from "@/lib/apiClient"
import { withStagePct } from "@/lib/ingestionStatus"
import { InstallComponentButton } from "@/components/setup/InstallComponentButton"
import { useAppStore } from "@/store"

const STAGE_LABELS: Record<string, string> = {
  downloading: "Downloading audio...",
  parsing: "Parsing document...",
  transcribing: "Transcribing...",
  correcting: "Checking transcript terms...",
  classifying: "Classifying content...",
  chunking: "Chunking text...",
  embedding: "Generating embeddings...",
  indexing: "Building keyword index...",
  summarizing: "Summarising sections...",
  entity_extract: "Extracting entities...",
  complete: "Complete!",
}

const SLOW_STAGES = new Set(["embedding", "entity_extract"])

const KIND_OPTIONS = [
  // "Book" reads as any long document, which put technical books here: the old
  // description said "non-fiction", the one word Technical also claims. Name
  // the writing rather than the length, and say what it is not.
  { value: "book" as const, label: "Book (prose)", description: "For novels, essays, history, biography, plays -- prose read start to finish. Not code or maths (including EPUB)" },
  { value: "technical" as const, label: "Tech Book", description: "For programming/CS books, manuals and long-form technical writing with code, formulae or numbered sections (sizing auto-tuned to length and structure)" },
  { value: "paper" as const, label: "Research Paper", description: "For academic papers with an abstract, method and references" },
  { value: "conversation" as const, label: "Conversation", description: "For chat exports, interviews, meeting transcripts" },
  { value: "notes" as const, label: "Notes", description: "For personal notes, web clips, short mixed content" },
  { value: "audio" as const, label: "Audio", description: "For lectures, podcasts, recorded talks (MP3, M4A, WAV)" },
  { value: "video" as const, label: "Video", description: "For lecture recordings, screen captures, video talks (MP4)" },
]

// Content types whose ingestion depends on an optional component.
const KIND_CAPABILITY: Partial<Record<string, CapabilityKey>> = {
  audio: "audio_ingest",
  video: "video_ingest",
}

type DialogTab = "upload" | "paste" | "url"
// "uploading"  = synchronous HTTP POST in flight (blocks close, brief)
// "tracking"   = doc accepted by backend, ingestion running in the global tracker
// "success"    = the doc this dialog launched finished
// "error"      = upload-time failure (tracker errors are surfaced via toast)
type Mode = "idle" | "uploading" | "tracking" | "success" | "error"

interface UploadDialogProps {
  open: boolean
  onClose: () => void
}


type KindOption = { value: UploadKind; label: string; description: string }

/** Three dots breathing in sequence, to say work is happening without a spinner.
 *
 *  Staggered `animate-pulse` rather than a JS interval: no timer to leak, and it
 *  stops with the element instead of outliving it.
 */
function WorkingDots() {
  return (
    <span aria-hidden className="inline-flex gap-0.5 pl-0.5 align-baseline">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="inline-block h-1 w-1 rounded-full bg-current animate-pulse"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  )
}

/** The document type, collapsed to the one line it usually is.
 *
 *  Seven options with a sentence each ran ~470px, so on the paste tab the
 *  fields the user actually came to fill sat below the fold. The type is
 *  auto-detected and rarely corrected, so the detected answer is what shows
 *  and the list is one click away.
 */
function ContentTypePicker({
  value,
  onChange,
  options,
  detecting = false,
}: {
  value: UploadKind | null
  onChange: (v: UploadKind) => void
  options: KindOption[]
  detecting?: boolean
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find((o) => o.value === value) ?? null

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <span className="text-body font-medium text-ink-1">Document type</span>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="h-6 px-2 text-caption">
          {open ? "Done" : "Change"}
        </Button>
      </div>

      {!open ? (
        <Button
          onClick={() => setOpen(true)}
          className="h-auto w-full flex-col items-stretch gap-0 whitespace-normal px-3 py-2 text-left font-normal"
        >
          <p className="text-body font-medium text-ink-1">
            {/* A choice the user has made outranks a detection still running:
                showing "Reading the document..." over their own selection reads
                as if the app were about to overrule them. It never does --
                detection is discarded once they pick. */}
            {selected ? (
              selected.label
            ) : detecting ? (
              <span className="inline-flex items-center">
                Reading the document
                <WorkingDots />
              </span>
            ) : (
              "Detect automatically"
            )}
          </p>
          <p className="text-caption text-ink-2">
            {selected
              ? detecting
                ? "Your choice. Add when you are ready."
                : `Detected. ${selected.description}`
              : detecting
                ? "Working out what this is. Pick one yourself to skip the wait."
                : "Luminary reads the document and decides. Change it if it gets it wrong."}
          </p>
        </Button>
      ) : (
        <div role="radiogroup" aria-label="Document type" className="grid gap-1.5 sm:grid-cols-2">
          {options.map((opt) => (
            <label
              key={opt.value}
              title={opt.description}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 transition-colors focus-within:ring-2 focus-within:ring-focus",
                value === opt.value ? "border-action bg-hover" : "border-hairline hover:border-line-strong",
              )}
            >
              <input
                type="radio"
                name="kind"
                value={opt.value}
                checked={value === opt.value}
                onChange={() => {
                  onChange(opt.value)
                  setOpen(false)
                }}
                className="accent-action"
              />
              <span className="text-body text-ink-1">{opt.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

export function UploadDialog({ open, onClose }: UploadDialogProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { track } = useIngestionTracker()

  const [tab, setTab] = useState<DialogTab>("url")
  // What this install can actually ingest. Offering a format we cannot process
  // sends the user through an upload that only fails at the transcription step.
  const { data: caps } = useCapabilities()
  const canAudio = capabilityOf(caps, "audio_ingest").available
  const canVideo = capabilityOf(caps, "video_ingest").available
  const canUrl = capabilityOf(caps, "web_ingest").available
  const acceptedTypes = acceptedExtensions({ canAudio, canVideo })
  const kindOptions = KIND_OPTIONS.filter((o) => {
    const cap = KIND_CAPABILITY[o.value]
    return !cap || capabilityOf(caps, cap).available
  })
  // Web URL leads: an article or a video is the most common thing to add and
  // the only one with nothing to prepare first. A file is second, and pasted
  // text -- which needs a title typed by hand -- is last.
  const availableTabs: DialogTab[] = canUrl ? ["url", "upload", "paste"] : ["upload", "paste"]
  const [isDragging, setIsDragging] = useState(false)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [rejection, setRejection] = useState<Rejection | null>(null)
  const [uploadType, setUploadType] = useState<UploadKind | null>(null)
  // True once the user has explicitly picked a type; auto-detection from the
  // filename must never override an explicit choice.
  const typeTouchedRef = useRef(false)
  // Detection runs against the file the user just chose, so a slow one must not
  // overwrite the answer for a file they have since replaced.
  const detectSeqRef = useRef(0)
  const [detecting, setDetecting] = useState(false)
  const [pasteLabel, setPasteLabel] = useState("")
  const [pasteText, setPasteText] = useState("")
  const [pasteType, setPasteType] = useState<UploadKind>("notes")
  const pasteTypeTouchedRef = useRef(false)
  const [url, setUrl] = useState("")
  const [urlError, setUrlError] = useState("")
  const [savedPage, setSavedPage] = useState<{ name: string; html: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const savedPageInputRef = useRef<HTMLInputElement>(null)

  const [mode, setMode] = useState<Mode>("idle")
  const [errorMessage, setErrorMessage] = useState("")
  // Components the failure can be fixed by installing, so the error offers the
  // install instead of telling the user to go and run a package manager.
  const [errorComponents, setErrorComponents] = useState<string[]>([])
  const [docTitle, setDocTitle] = useState("")
  const [fileSizeMB, setFileSizeMB] = useState(0)
  const [trackedDocId, setTrackedDocId] = useState<string | null>(null)
  // Collections to assign the new doc to at ingest (docs/02-ingest-and-doc-overview.md).
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<string[]>([])
  const assignedRef = useRef(false)
  const uploadStartRef = useRef<number>(0)
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const trackedJob = useIngestionJob(trackedDocId)

  const { data: collectionTree } = useQuery({
    queryKey: ["collections-tree"],
    queryFn: () => apiGet<CollectionTreeItem[]>("/collections/tree"),
    enabled: open,
  })

  const { data: connectors } = useQuery({ queryKey: CONNECTORS_KEY, queryFn: listConnectors, enabled: open })
  const claimed = useMemo(() => connectorForUrl(connectors ?? [], url), [connectors, url])
  const [connecting, setConnecting] = useState<Connector | null>(null)
  const [preview, setPreview] = useState<ConnectorPreview | null>(null)
  const [picks, setPicks] = useState<Picks>({})
  const [connectorInputs, setConnectorInputs] = useState<Record<string, string>>({})
  const [previewing, setPreviewing] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)

  async function handlePreview() {
    if (!claimed) return
    setPreviewing(true)
    setPreviewError(null)
    try {
      const found = await previewLink(claimed.name, url.trim())
      setPreview(found)
      setPicks(defaultPicks(found))
    } catch (err) {
      const signIn = signInRequiredFor(err)
      if (signIn) setConnecting(claimed)
      else setPreviewError(detailFromError(err, `Could not read this ${claimed.label} link`).message)
    } finally {
      setPreviewing(false)
    }
  }

  // Once the doc is accepted (trackedDocId set), assign it to the chosen collections
  // via the tested POST /documents/{id}/collections. Fires once per upload.
  useEffect(() => {
    if (!trackedDocId || selectedCollectionIds.length === 0 || assignedRef.current) return
    assignedRef.current = true
    apiPost(`/documents/${trackedDocId}/collections`, { collection_ids: selectedCollectionIds })
      .then(() => queryClient.invalidateQueries({ queryKey: ["documents"] }))
      .catch((err) => {
        assignedRef.current = false
        logger.warn("[upload] collection assignment failed", { err })
      })
  }, [trackedDocId, selectedCollectionIds, queryClient])

  // Surface tracker errors / completions for the doc this dialog launched.
  useEffect(() => {
    if (!trackedJob) return
    if (trackedJob.status === "complete" && mode === "tracking") {
      setMode("success")
      autoCloseTimerRef.current = setTimeout(() => {
        reset()
        onClose()
      }, 3000)
    } else if (trackedJob.status === "error" && mode === "tracking") {
      setMode("error")
      setErrorMessage(trackedJob.errorMessage ?? "Couldn't add the document")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackedJob?.status])

  function clearAutoClose() {
    if (autoCloseTimerRef.current) {
      clearTimeout(autoCloseTimerRef.current)
      autoCloseTimerRef.current = null
    }
  }

  useEffect(() => () => clearAutoClose(), [])

  // A file dropped on the window arrives here already vetted by WindowDropZone.
  // Cleared on pickup so reopening the dialog does not resurrect it.
  const pendingUpload = useAppStore((s) => s.pendingUpload)
  const clearPendingUpload = useAppStore((s) => s.clearPendingUpload)
  useEffect(() => {
    if (!open || !pendingUpload) return
    // A dropped file is a file, whatever tab leads.
    setTab("upload")
    setSelectedFile(pendingUpload)
    setRejection(null)
    if (!typeTouchedRef.current) {
      setUploadType(kindFromFilename(pendingUpload.name))
      void runDetection(pendingUpload)
    }
    clearPendingUpload()
  }, [open, pendingUpload, clearPendingUpload])

  useEffect(() => {
    if (!canUrl && tab === "url") setTab("upload")
  }, [canUrl, tab])

  function reset() {
    clearAutoClose()
    setSelectedFile(null)
    setRejection(null)
    setUploadType(null)
    typeTouchedRef.current = false
    detectSeqRef.current += 1
    setDetecting(false)
    setPasteLabel("")
    setPasteText("")
    setPasteType("notes")
    pasteTypeTouchedRef.current = false
    setUrl("")
    setUrlError("")
    setSavedPage(null)
    setTab(canUrl ? "url" : "upload")
    setMode("idle")
    setErrorMessage("")
    setErrorComponents([])
    setDocTitle("")
    setFileSizeMB(0)
    setTrackedDocId(null)
    setSelectedCollectionIds([])
    setPreview(null)
    setPicks({})
    setConnectorInputs({})
    setPreviewError(null)
    assignedRef.current = false
  }

  function handleClose() {
    // Only block close during the brief synchronous upload POST. Once the doc is
    // accepted by the backend, ingestion runs in the global tracker and the user
    // is free to dismiss the dialog -- progress surfaces via toasts and the library list.
    if (mode === "uploading") return
    reset()
    onClose()
  }

  // Accept, or say why not. Silently discarding the file read as a dead app,
  // especially for audio, which is refused only because a component is missing.
  function acceptFile(file: File) {
    const rejection = describeRejection(file.name, { canAudio, canVideo })
    if (rejection) {
      setRejection(rejection)
      return
    }
    setRejection(null)
    setSelectedFile(file)
    if (!typeTouchedRef.current) {
      setUploadType(kindFromFilename(file.name))
      void runDetection(file)
    }
  }

  /** Ask the backend what this file is, so the user can correct it before adding. */
  async function runDetection(file: File) {
    const fromName = kindFromFilename(file.name)
    // The extension already settles media and EPUB; reading those costs time
    // and cannot change the answer.
    if (fromName) return
    const seq = ++detectSeqRef.current
    setDetecting(true)
    try {
      const detected = await detectFileType(file)
      if (seq !== detectSeqRef.current) return
      // The classifier answers in the stored vocabulary; the picker offers a
      // narrower set. Mapping is what stops a correct answer rendering as no
      // answer at all.
      const value = toPickerValue(detected)
      logger.info("[Upload] type detected", {
        filename: file.name,
        detected,
        shown: value,
      })
      if (value && !typeTouchedRef.current) setUploadType(value)
    } finally {
      if (seq === detectSeqRef.current) setDetecting(false)
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files[0]
    if (file) acceptFile(file)
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) acceptFile(file)
  }

  const progress = mode === "success" ? 100 : trackedJob?.progressPct ?? 0
  const currentStage = trackedJob?.stage ?? ""
  const stageLabel = useMemo(() => {
    if (mode === "uploading") return tab === "url" ? "Fetching the page..." : "Uploading..."
    if (mode === "success") return "Complete!"
    if (currentStage) {
      const label = STAGE_LABELS[currentStage]
      return label ? withStagePct(label, trackedJob?.stagePct) : `Processing (${progress}%)...`
    }
    return ""
  }, [mode, tab, currentStage, progress, trackedJob?.stagePct])

  function timeEstimate(): string {
    if (mode !== "tracking" || progress >= 95) return ""
    if (SLOW_STAGES.has(currentStage)) {
      return fileSizeMB > 0.3 ? "Large documents can take several minutes here" : "Processing..."
    }
    const totalSec = Math.max(20, 15 + Math.ceil(fileSizeMB * 60))
    const elapsed = Math.ceil((Date.now() - uploadStartRef.current) / 1000)
    const remaining = Math.max(0, totalSec - elapsed)
    if (remaining <= 0) return "Almost done..."
    if (remaining > 120) return `About ${Math.ceil(remaining / 60)} min remaining`
    return `About ${remaining}s remaining`
  }

  // `kind` is the person's own choice or null; a detection is shown, never sent.
  async function doSubmit(file: File, title: string, kind: UploadKind | null) {
    uploadStartRef.current = Date.now()
    const sizeMB = file.size / (1024 * 1024)
    setFileSizeMB(sizeMB)
    setMode("uploading")
    setDocTitle(title)
    logger.info("[Upload] start", { filename: file.name, size_mb: sizeMB.toFixed(2), kind })

    try {
      const { documentId: docId, duplicate } = await submitFile(file, kind)
      logger.info("[Upload] uploaded", { filename: file.name, doc_id: docId, duplicate })
      if (duplicate) {
        // Ingestion dedupes on file hash and this copy is already complete, so
        // there is no job to follow. Tracking it would show a progress card that
        // never moves, which is what made a re-upload look like it did nothing.
        toast.success(`${title} is already in your library`)
        reset()
        onClose()
        return
      }
      track(docId, title)
      setTrackedDocId(docId)
      // Close the dialog immediately — progress is shown via the
      // IngestionProgressPills widget in the bottom-left corner.
      reset()
      onClose()
    } catch {
      const errMsg = "Upload failed. Please try again."
      logger.error("[Upload] failed", { stage: "upload", error_message: errMsg, filename: file.name })
      setMode("error")
      setErrorMessage(errMsg)
      toast.error(errMsg)
    }
  }

  async function handleUploadSubmit() {
    if (!selectedFile) return
    if (isKindleClippings(selectedFile.name)) {
      await doSubmitKindle(selectedFile)
      return
    }
    const title = selectedFile.name.replace(/\.[^/.]+$/, "")
    await doSubmit(selectedFile, title, typeTouchedRef.current ? uploadType : null)
  }

  async function doSubmitKindle(file: File) {
    uploadStartRef.current = Date.now()
    setMode("uploading")
    setDocTitle(file.name)
    logger.info("[Upload] kindle start", { filename: file.name })
    try {
      const result = await submitKindleFile(file)
      const bookCount = result.book_count
      logger.info("[Upload] kindle uploaded", { filename: file.name, book_count: bookCount })
      // Each Kindle book ingests independently in the background; register them all.
      for (const id of result.document_ids) track(id, `Kindle book (${id.slice(0, 8)})`)
      void queryClient.invalidateQueries({ queryKey: ["documents"] })
      void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
      toast.success(`Imported ${bookCount} book${bookCount !== 1 ? "s" : ""} from Kindle clippings`)
      setMode("success")
      autoCloseTimerRef.current = setTimeout(() => {
        reset()
        onClose()
      }, 3000)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "Kindle import failed."
      logger.error("[Upload] kindle failed", { error_message: errMsg, filename: file.name })
      setMode("error")
      setErrorMessage(errMsg)
      toast.error(errMsg)
    }
  }

  async function handlePasteSubmit() {
    if (!pasteLabel.trim() || !pasteText.trim()) return
    const filename = pasteLabel.trim().replace(/[^a-z0-9_-]/gi, "_").toLowerCase() + ".txt"
    const file = new File([pasteText], filename, { type: "text/plain" })
    await doSubmit(file, pasteLabel.trim(), pasteTypeTouchedRef.current ? pasteType : null)
  }

  async function handleSavedPageChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    const html = await file.text()
    setSavedPage({ name: file.name, html })
    if (!url.trim()) {
      setUrl(savedFromUrl(html) ?? "")
      setUrlError("")
    }
  }

  // `signedIn` is passed by the connect modal: its success lands before the connector list
  // refetches, so the cached list would open the modal again.
  async function handleUrlSubmit({ signedIn = false }: { signedIn?: boolean } = {}) {
    const urlValue = url.trim()
    if (!urlValue) {
      setUrlError("Enter a URL")
      return
    }
    setUrlError("")

    let input: Record<string, string | string[]> = {}
    if (claimed) {
      if (!signedIn && claimed.credentials.length > 0 && !claimed.connected) {
        setConnecting(claimed)
        return
      }
      const typed = fieldValues(claimed.inputs, connectorInputs)
      if (typed.missing.length > 0) {
        setUrlError(`Fill in ${typed.missing.join(", ")}`)
        return
      }
      input = typed.values
      if (preview) {
        const chosen = pickInput(preview, picks)
        if (chosen.missing.length > 0) {
          setUrlError(`Choose at least one: ${chosen.missing.join(", ")}`)
          return
        }
        input = { ...input, ...chosen.input }
      }
    }

    uploadStartRef.current = Date.now()
    setMode("uploading")
    setDocTitle(urlValue)
    logger.info("[Upload] url start", { url: urlValue, connector: claimed?.name })
    try {
      const { documentId, warnings } = claimed
        ? { documentId: await ingestLink(claimed.name, urlValue, input), warnings: [] as string[] }
        : await submitUrl(urlValue, savedPage?.html)
      track(documentId, urlValue)
      setTrackedDocId(documentId)
      // The dialog closes immediately, so any extraction notices need a long
      // dwell to survive the transition and stay readable.
      for (const warning of warnings) {
        toast.warning(warning, { duration: 12000 })
      }
      // Close the dialog immediately — progress is shown via the
      // IngestionProgressPills widget in the bottom-left corner.
      reset()
      onClose()
    } catch (err) {
      const signIn = signInRequiredFor(err)
      const needs = signIn ? (connectors ?? []).find((c) => c.name === signIn) : undefined
      if (needs) {
        setConnecting(needs)
        setMode("idle")
        return
      }
      const failure = claimed ? detailFromError(err, "Couldn't add the document.") : err
      const errMsg = failure instanceof Error ? failure.message : "Couldn't add the document."
      logger.error("[Upload] url failed", { error_message: errMsg, url: urlValue })
      setMode("error")
      setErrorMessage(errMsg)
      setErrorComponents(failure instanceof ComponentsRequiredError ? failure.components : [])
      toast.error(errMsg)
    }
  }

  async function handleRetry() {
    setErrorMessage("")
    if (tab === "upload" && selectedFile) {
      await handleUploadSubmit()
    } else if (tab === "paste" && pasteLabel.trim() && pasteText.trim() && pasteType) {
      await handlePasteSubmit()
    } else if (tab === "url" && url.trim()) {
      await handleUrlSubmit()
    } else {
      setMode("idle")
    }
  }

  if (!open) return null

  // Only the synchronous upload POST blocks dialog dismissal. Tracking is
  // background work owned by the global tracker.
  const closeBlocked = mode === "uploading"
  const showProgress = mode === "uploading" || mode === "tracking"

  return (
    <Dialog open onOpenChange={(o) => !o && handleClose()}>
      <DialogContent
        className="max-w-lg gap-0"
        onInteractOutside={(e) => closeBlocked && e.preventDefault()}
        onEscapeKeyDown={(e) => closeBlocked && e.preventDefault()}
      >
        <DialogTitle className="mb-4 text-title">Add Content</DialogTitle>
        <DialogDescription className="sr-only">Upload a file, add a web link, or paste text.</DialogDescription>

        {mode === "success" && (
          <div className="flex flex-col items-center gap-4 py-6 text-center">
            <CheckCircle2 aria-hidden className="size-10 text-positive" />
            <div>
              <p className="font-semibold text-ink-1">{docTitle}</p>
              <p className="text-body text-ink-2">Added successfully</p>
            </div>
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                reset()
                onClose()
                navigate("/library")
              }}
            >
              View in library
            </Button>
            <p className="text-caption text-ink-2">Closing in 3 seconds...</p>
          </div>
        )}

        {showProgress && (
          <div className="flex flex-col gap-4 py-2">
            <Progress value={progress} />
            <div className="flex items-center justify-between text-body">
              <span className="text-ink-1">{stageLabel}</span>
              <span className="text-caption text-ink-2">{timeEstimate()}</span>
            </div>
            <p className="text-center text-caption text-ink-2">
              {mode === "uploading"
                ? tab === "url" ? "Reading the page and its images" : "Uploading file — please wait"
                : "Processing runs in the background. You can close this dialog and keep working."}
            </p>
          </div>
        )}

        {mode === "error" && (
          <div className="flex flex-col gap-4">
            <Notice tone="negative" className="flex-col items-stretch gap-2 px-4 py-3">
              <p className="text-body font-medium">
                {errorComponents.length > 0 ? "One more step" : "Upload failed"}
              </p>
              <p className="mt-0.5 text-caption">{errorMessage}</p>
              {errorComponents.map((id) => (
                <InstallComponentButton key={id} componentId={id} />
              ))}
            </Notice>
            <div className="flex gap-2">
              <Button variant="primary" size="md" onClick={() => void handleRetry()} className="flex-1">
                Try again
              </Button>
              <Button
                size="md"
                onClick={() => {
                  setMode("idle")
                  setErrorMessage("")
                }}
                className="flex-1"
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {mode === "idle" && (
          <>
            <SegmentedControl
              label="Add from"
              value={tab}
              onChange={setTab}
              options={availableTabs.map((t) => ({
                value: t,
                label: t === "upload" ? "Upload File" : t === "paste" ? "Paste Text" : "Web URL",
              }))}
              className="mb-4 flex w-full"
            />

            {tab === "url" ? (
              <div className="space-y-4">
                <div>
                  <label htmlFor="upload-url" className={LABEL}>
                    URL <span aria-hidden className="text-negative-fg">*</span>
                  </label>
                  <input
                    id="upload-url"
                    type="url"
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value)
                      setUrlError("")
                      // A preview describes one link; editing the link discards it.
                      setPreview(null)
                      setPicks({})
                      setPreviewError(null)
                    }}
                    placeholder="https://example.com/article, or a link a connector takes"
                    className={FIELD}
                  />
                  {urlError && (
                    <p role="alert" className="mt-1 text-caption text-negative-fg">{urlError}</p>
                  )}
                  {claimed && (
                    <ConnectorLinkPanel
                      connector={claimed}
                      preview={preview}
                      picks={picks}
                      previewing={previewing}
                      previewError={previewError}
                      inputs={connectorInputs}
                      onInputs={setConnectorInputs}
                      onConnect={() => setConnecting(claimed)}
                      onPreview={() => void handlePreview()}
                      onPicks={setPicks}
                    />
                  )}
                  {!url && !urlError && (
                    <p className="mt-1 text-caption text-ink-2">
                      Articles are extracted to Markdown. A link an installed connector takes, such as a YouTube video, goes to that connector. All processing is local.
                    </p>
                  )}
                </div>
                <div className="text-caption text-ink-2">
                  {savedPage ? (
                    <div className="flex items-center justify-between rounded-md border border-hairline bg-sunken px-2.5 py-1">
                      <span className="truncate text-ink-1">Saved page: {savedPage.name}</span>
                      <IconButton label="Remove saved page" onClick={() => setSavedPage(null)} className="ml-2 size-6 [&_svg]:size-3.5">
                        <X />
                      </IconButton>
                    </div>
                  ) : (
                    <>
                      <Button
                        variant="ghost"
                        onClick={() => savedPageInputRef.current?.click()}
                        className="-ml-1 h-auto whitespace-normal px-1 py-0.5 text-left text-caption font-medium text-ink-1 hover:bg-transparent hover:underline"
                      >
                        Article needs a sign-in? Attach the page saved from your browser
                      </Button>
                      <p className="mt-0.5">
                        Save it while signed in with Save Page As, format "Webpage, HTML Only".
                      </p>
                    </>
                  )}
                  <input
                    ref={savedPageInputRef}
                    type="file"
                    accept=".html,.htm"
                    className="hidden"
                    aria-label="Saved page"
                    onChange={(e) => void handleSavedPageChange(e)}
                  />
                </div>
                <Button variant="primary" size="md" onClick={() => void handleUrlSubmit()} disabled={!url.trim()} className="w-full">
                  Add
                </Button>
              </div>
            ) : tab === "upload" ? (
              <div className="space-y-4">
                {selectedFile && isKindleClippings(selectedFile.name) ? (
                  <Notice tone="info">
                    <p className="font-medium">Kindle clippings detected</p>
                    <p className="text-caption">
                      Each book's highlights will be imported as a separate document tagged with Kindle.
                    </p>
                  </Notice>
                ) : (
                  <ContentTypePicker
                    value={uploadType}
                    detecting={detecting}
                    options={kindOptions}
                    onChange={(v) => {
                      typeTouchedRef.current = true
                      setUploadType(v)
                      // The user has decided, so the request in flight is moot.
                      // Bumping the sequence discards its result and clears the
                      // indicator, rather than leaving "Reading the document"
                      // running underneath a choice that has already been made.
                      detectSeqRef.current += 1
                      setDetecting(false)
                    }}
                  />
                )}

                {collectionTree && collectionTree.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="lum-eyebrow">Add to collection (optional)</div>
                    <div className="flex flex-wrap gap-1.5">
                      {collectionTree.map((c) => {
                        const on = selectedCollectionIds.includes(c.id)
                        return (
                          <Chip
                            key={c.id}
                            selected={on}
                            onClick={() =>
                              setSelectedCollectionIds((prev) =>
                                on ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                              )
                            }
                            className="h-7 px-2.5 text-caption"
                          >
                            {c.name}
                          </Chip>
                        )
                      })}
                    </div>
                  </div>
                )}

                <div
                  onDragOver={(e) => {
                    e.preventDefault()
                    setIsDragging(true)
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={cn(
                    "flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center transition-colors focus-within:ring-2 focus-within:ring-focus",
                    isDragging ? "border-action bg-hover" : "border-hairline hover:border-line-strong",
                  )}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload aria-hidden className="mb-2 size-8 text-ink-3" />
                  {selectedFile ? (
                    <div className="text-body">
                      <p className="font-medium text-ink-1">{selectedFile.name}</p>
                      <p className="text-ink-2">
                        {(selectedFile.size / 1024).toFixed(1)} KB
                      </p>
                    </div>
                  ) : (
                    <div className="text-body text-ink-2">
                      <p>Drag & drop or click to select</p>
                      <p className="mt-1 text-caption">{acceptedTypes.join(", ")}</p>
                    </div>
                  )}
                  {/* sr-only, not hidden: the keyboard reaches the drop zone through this input. */}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={acceptedTypes.join(",")}
                    aria-label="Choose a file"
                    className="sr-only"
                    onChange={handleFileChange}
                  />
                </div>

                {rejection && (
                  <Notice className="flex-col items-stretch gap-2 text-caption">
                    <span>{rejection.message}</span>
                    {rejection.componentId && (
                      <InstallComponentButton componentId={rejection.componentId} />
                    )}
                  </Notice>
                )}

                <Button variant="primary" size="md" onClick={() => void handleUploadSubmit()} disabled={!selectedFile} className="w-full">
                  Add
                </Button>
              </div>
            ) : (
              <div className="space-y-4">
                <ContentTypePicker
                  value={pasteType}
                  options={kindOptions}
                  onChange={(v) => {
                    pasteTypeTouchedRef.current = true
                    setPasteType(v)
                  }}
                />

                <div>
                  <label htmlFor="paste-label" className={LABEL}>
                    Label <span aria-hidden className="text-negative-fg">*</span>
                  </label>
                  <input
                    id="paste-label"
                    type="text"
                    value={pasteLabel}
                    onChange={(e) => setPasteLabel(e.target.value)}
                    placeholder="Document title"
                    className={FIELD}
                  />
                </div>

                <div>
                  <label htmlFor="paste-text" className={LABEL}>
                    Text <span aria-hidden className="text-negative-fg">*</span>
                  </label>
                  <textarea
                    id="paste-text"
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                    placeholder="Paste your text here..."
                    rows={8}
                    className={FIELD}
                  />
                </div>

                <Button
                  variant="primary"
                  size="md"
                  onClick={() => void handlePasteSubmit()}
                  disabled={!pasteLabel.trim() || !pasteText.trim()}
                  className="w-full"
                >
                  Add
                </Button>
              </div>
            )}
          </>
        )}

        <ConnectorConnectModal
          connector={connecting}
          onClose={() => setConnecting(null)}
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: CONNECTORS_KEY })
            if (url.trim()) void handleUrlSubmit({ signedIn: true })
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
