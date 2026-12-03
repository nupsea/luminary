// Sortable library table view (alternative to the card grid). Sort state
// is local; the parent owns row-click navigation.

import { ChevronDown, ChevronUp, ChevronsUpDown, Star } from "lucide-react"
import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toggleDocumentFavorite } from "./api"

import { humanizeTitle } from "@/lib/humanizeTitle"
import { Badge } from "@/components/ui/badge"
import { Button, IconButton } from "@/components/ui/button"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { KIND_LABELS, STATUS_LABELS, STATUS_VARIANTS, formatDate } from "@/components/library/utils"
import type { DocumentListItem } from "@/components/library/types"

type TableSortCol = "title" | "created_at"

interface LibraryTableProps {
  items: DocumentListItem[]
  isLoading: boolean
  isError: boolean
  onRowClick: (id: string) => void
  onRetry: () => void
  onToggleFavorite?: (id: string, isFavorite: boolean) => void
}

function SortIcon({
  col,
  sortCol,
  sortDir,
}: {
  col: TableSortCol
  sortCol: TableSortCol | null
  sortDir: "asc" | "desc"
}) {
  if (sortCol !== col) return <ChevronsUpDown aria-hidden className="text-ink-3" />
  return sortDir === "asc" ? <ChevronUp aria-hidden className="text-ink-1" /> : <ChevronDown aria-hidden className="text-ink-1" />
}

export function LibraryTable({ items, isLoading, isError, onRowClick, onRetry, onToggleFavorite }: LibraryTableProps) {
  const queryClient = useQueryClient()
  const [sortCol, setSortCol] = useState<TableSortCol | null>(null)
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")

  async function handleStarClick(e: React.MouseEvent, docId: string, currentFav: boolean) {
    e.stopPropagation()
    try {
      if (onToggleFavorite) {
        onToggleFavorite(docId, !currentFav)
      } else {
        await toggleDocumentFavorite(docId, !currentFav)
        void queryClient.invalidateQueries({ queryKey: ["documents"] })
        void queryClient.invalidateQueries({ queryKey: ["library-facets"] })
        void queryClient.invalidateQueries({ queryKey: ["documents-recent"] })
      }
    } catch {
      // ignore
    }
  }

  function handleColClick(col: TableSortCol) {
    if (sortCol === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"))
    } else {
      setSortCol(col)
      setSortDir("asc")
    }
  }

  const sorted = [...items].sort((a, b) => {
    if (!sortCol) return 0
    const dir = sortDir === "asc" ? 1 : -1
    if (sortCol === "title") return a.title.localeCompare(b.title) * dir
    return (new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) * dir
  })

  if (isError) {
    return (
      <Notice action={<Button onClick={onRetry}>Retry</Button>}>
        Could not load library. Check that the backend is running.
      </Notice>
    )
  }

  const sortHeader = (col: TableSortCol, label: string) => (
    <Button
      variant="ghost"
      onClick={() => handleColClick(col)}
      className="-ml-2 h-7 gap-1 px-2 text-caption [&_svg]:size-3"
    >
      {label}
      <SortIcon col={col} sortCol={sortCol} sortDir={sortDir} />
    </Button>
  )

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-8 px-2" aria-label="Favorite" />
          <TableHead aria-sort={sortCol === "title" ? (sortDir === "asc" ? "ascending" : "descending") : undefined}>
            {sortHeader("title", "Title")}
          </TableHead>
          <TableHead>Content Type</TableHead>
          <TableHead>Format</TableHead>
          <TableHead aria-sort={sortCol === "created_at" ? (sortDir === "asc" ? "ascending" : "descending") : undefined}>
            {sortHeader("created_at", "Ingested At")}
          </TableHead>
          <TableHead className="text-right">Chunks</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {isLoading
          ? Array.from({ length: 5 }).map((_, i) => (
              <TableRow key={i}>
                <TableCell className="w-8 px-2"><Skeleton className="h-4 w-4" /></TableCell>
                <TableCell><Skeleton className="h-4 w-48" /></TableCell>
                <TableCell><Skeleton className="h-4 w-20" /></TableCell>
                <TableCell><Skeleton className="h-4 w-12" /></TableCell>
                <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                <TableCell><Skeleton className="h-4 w-10" /></TableCell>
                <TableCell><Skeleton className="h-4 w-20" /></TableCell>
              </TableRow>
            ))
          : sorted.length === 0
          ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-body text-ink-2">
                  No documents yet. Upload your first document to get started.
                </TableCell>
              </TableRow>
            )
          : sorted.map((doc) => (
              <TableRow
                key={doc.id}
                className="cursor-pointer"
                onClick={() => onRowClick(doc.id)}
              >
                <TableCell className="w-8 px-2">
                  <IconButton
                    label={doc.is_favorite ? "Remove from favorites" : "Add to favorites"}
                    tooltip={false}
                    aria-pressed={Boolean(doc.is_favorite)}
                    onClick={(e) => void handleStarClick(e, doc.id, Boolean(doc.is_favorite))}
                    className={cn("size-6 [&_svg]:size-3.5", doc.is_favorite ? "text-caution" : "text-ink-3 hover:text-caution")}
                  >
                    <Star className={cn(doc.is_favorite && "fill-current")} />
                  </IconButton>
                </TableCell>
                <TableCell>
                  {/* The row is a mouse target; this is the keyboard's way in. */}
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation()
                      onRowClick(doc.id)
                    }}
                    className="-mx-2 h-auto min-h-7 whitespace-normal px-2 text-left text-body font-medium text-ink-1 hover:bg-transparent hover:underline"
                  >
                    {humanizeTitle(doc.title)}
                  </Button>
                </TableCell>
                <TableCell>
                  <Badge variant="neutral">{KIND_LABELS[doc.kind]}</Badge>
                </TableCell>
                <TableCell className="text-caption capitalize text-ink-2">
                  {doc.format}
                </TableCell>
                <TableCell className="text-caption text-ink-2">
                  {formatDate(doc.created_at)}
                </TableCell>
                <TableCell className="text-right text-caption tabular-nums text-ink-2">
                  {doc.chunk_count}
                </TableCell>
                <TableCell>
                  <Badge variant={STATUS_VARIANTS[doc.learning_status]}>
                    {STATUS_LABELS[doc.learning_status]}
                  </Badge>
                </TableCell>
              </TableRow>
            ))}
      </TableBody>
    </Table>
  )
}
