import { useState, useMemo } from "react"
import { apiUrl } from "@/lib/apiClient"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { KIND_TONE } from "./kindTone"
import { isYouTubeDoc, getYouTubeThumbnail, KIND_ICONS, KIND_LABELS } from "./utils"
import type { DocumentListItem } from "./types"
import { cn } from "@/lib/utils"
import { Sparkles } from "lucide-react"

interface DocumentCoverTileProps {
  doc: DocumentListItem
  className?: string
}

function hashString(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

/**
 * The cover drawn when a document has no image: a flat surface whose pattern and watermark carry
 * the kind's colour (`KIND_TONE`), with the title and summary in ink.
 */
function ProceduralCoverTile({ doc }: { doc: DocumentListItem }) {
  const Icon = KIND_ICONS[doc.kind] || Sparkles
  const hash = useMemo(() => hashString(doc.id + doc.title), [doc.id, doc.title])
  const tone = KIND_TONE[doc.kind] ?? KIND_TONE.notes
  const theme = { accent: tone.text, iconColor: cn(tone.text, "opacity-15") }

  // SVG grid pattern variation based on hash
  const patternSeed = hash % 3

  // Description from summary_one_sentence
  const description = doc.summary_one_sentence || ""

  return (
    <div className="relative flex h-full w-full select-none flex-col justify-between overflow-hidden bg-sunken p-3">
      {/* Background SVG ambient pattern */}
      <svg
        className="absolute inset-0 h-full w-full opacity-25 dark:opacity-15 pointer-events-none"
        xmlns="http://www.w3.org/2000/svg"
        fill="none"
      >
        <defs>
          <pattern
            id={`grid-${doc.id}`}
            width={patternSeed === 0 ? "16" : patternSeed === 1 ? "24" : "12"}
            height={patternSeed === 0 ? "16" : patternSeed === 1 ? "24" : "12"}
            patternUnits="userSpaceOnUse"
          >
            {patternSeed === 0 ? (
              <circle cx="2" cy="2" r="1" fill="currentColor" className={theme.accent} />
            ) : patternSeed === 1 ? (
              <path d="M 24 0 L 0 0 0 24" fill="none" stroke="currentColor" strokeWidth="0.5" className={theme.accent} />
            ) : (
              <path d="M 0 6 L 12 6 M 6 0 L 6 12" stroke="currentColor" strokeWidth="0.5" className={theme.accent} />
            )}
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#grid-${doc.id})`} />
      </svg>

      {/* Watermark icon in background corner */}
      <Icon
        className={cn(
          "absolute -bottom-3 -right-3 h-20 w-20 pointer-events-none transition-transform duration-500 group-hover/tile:scale-110 group-hover/tile:rotate-6",
          theme.iconColor,
        )}
      />

      {/* Top Header: Content type badge + Format pill */}
      <div className="relative z-10 flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon size={12} className={cn("shrink-0", theme.accent)} />
          <span className="truncate text-eyebrow font-bold uppercase text-ink-2">
            {doc.facets?.domain || KIND_LABELS[doc.kind]}
          </span>
          {doc.facets?.form && (
            <>
              <span className="text-eyebrow text-ink-3">·</span>
              <span className="truncate text-eyebrow capitalize tracking-normal text-ink-2">{doc.facets.form}</span>
            </>
          )}
        </div>
        <span className="shrink-0 rounded-sm border border-hairline bg-raised px-1.5 py-0.5 text-eyebrow font-semibold tracking-normal text-ink-2">
          {doc.format.toUpperCase()}
        </span>
      </div>

      {/* Center content: Prominent Title + Brief Description */}
      <div className="relative z-10 my-auto py-1">
        <h3 className="line-clamp-2 text-sm font-bold leading-snug tracking-tight text-ink-1">{humanizeTitle(doc.title)}</h3>
        {description && (
          <p className="mt-1 line-clamp-2 text-caption leading-relaxed text-ink-2">{description}</p>
        )}
      </div>

      {/* Bottom meta row */}
      <div className="relative z-10 flex items-center justify-between text-eyebrow font-medium tracking-normal text-ink-2">
        <span>
          {doc.page_count > 0
            ? `${doc.page_count} pages`
            : doc.word_count > 0
              ? `${doc.word_count.toLocaleString()} words`
              : doc.format.toUpperCase()}
        </span>
        {doc.audio_duration_seconds != null && (
          <span>{Math.round(doc.audio_duration_seconds / 60)}m</span>
        )}
      </div>
    </div>
  )
}

export function DocumentCoverTile({ doc, className }: DocumentCoverTileProps) {
  const [imageError, setImageError] = useState(false)
  const [imageLoaded, setImageLoaded] = useState(false)

  const isYouTube = isYouTubeDoc(doc)
  const candidateUrl = useMemo(() => {
    if (isYouTube) {
      const yt = getYouTubeThumbnail(doc.source_url)
      if (yt) return yt
    }
    return apiUrl(`/documents/${doc.id}/cover`)
  }, [isYouTube, doc.source_url, doc.id])

  return (
    <div
      className={cn(
        "group/tile relative mt-2.5 aspect-[16/9] w-full overflow-hidden rounded-lg border border-hairline bg-sunken transition-colors hover:border-line-strong",
        className,
      )}
      title={doc.summary_one_sentence || doc.title}
    >
      {!imageError && candidateUrl ? (
        <>
          {/* Skeleton pulse while loading image */}
          {!imageLoaded && (
            <div className="absolute inset-0 animate-pulse bg-muted/70" />
          )}

          {/* Ambient blurred backdrop for portrait book covers */}
          <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
            <img
              src={candidateUrl}
              alt=""
              className="h-full w-full object-cover blur-xl scale-125 opacity-35 dark:opacity-25"
            />
          </div>

          <img
            src={candidateUrl}
            alt={humanizeTitle(doc.title)}
            loading="lazy"
            onLoad={() => setImageLoaded(true)}
            onError={() => setImageError(true)}
            className={cn(
              "relative z-10 h-full w-full object-contain p-1 drop-shadow-sm transition-transform duration-500 ease-out group-hover:scale-105 group-hover:brightness-[1.03]",
              imageLoaded ? "opacity-100" : "opacity-0",
            )}
          />

          {/* Frosted subtle glass bottom badge with format or duration */}
          <div className="absolute bottom-1.5 right-1.5 z-20 flex items-center gap-1 rounded-sm bg-raised/85 px-1.5 py-0.5 text-eyebrow font-medium tracking-normal text-ink-1 backdrop-blur-sm">
            <span>{isYouTube ? "YouTube" : doc.format.toUpperCase()}</span>
          </div>
        </>
      ) : (
        <ProceduralCoverTile doc={doc} />
      )}
    </div>
  )
}
