/**
 * A few questions when the reader opens an unpractised chapter (#628), in the chapters drawn
 * into the pretest's "on" arm. Opening the chapter draws its arm; the server decides, so the
 * comparison stays random whatever the reader does next. Asked once per chapter per session.
 */

import { useCallback, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"

import { markAsked, wasAsked } from "@/lib/askedOnce"
import {
  type Chapter,
  type ChapterPretest,
  type ReaderPlace,
  chapterIndexAt,
  chapterOpened,
  fetchChapters,
  startPretest,
  stillBefore,
} from "@/lib/chapterApi"

const askedKey = (documentId: string) => `chapter-pretest-${documentId}`

export interface OpenPretest {
  chapter: Chapter
  cards: ChapterPretest["cards"]
}

export function useChapterPretest(documentId: string) {
  const { data } = useQuery({
    queryKey: ["chapters", documentId],
    queryFn: () => fetchChapters(documentId),
    staleTime: 60_000,
  })
  const [pretest, setPretest] = useState<OpenPretest | null>(null)
  const current = useRef<number | undefined>(undefined)
  const latest = useRef<ReaderPlace | null>(null)

  const reach = useCallback(
    (place: ReaderPlace) => {
      latest.current = place
      const chapters = data?.chapters ?? []
      const opened = chapterOpened(chapters, current.current, place)
      current.current = chapterIndexAt(chapters, place) ?? current.current
      setPretest((open) => (open && !stillBefore(chapters, place, open.chapter.id) ? null : open))
      if (!opened || wasAsked(askedKey(documentId), opened.id)) return
      markAsked(askedKey(documentId), opened.id)
      startPretest(documentId, opened.id)
        .then((got) => {
          // The reader may have read on while this was drawn; a pretest after reading is not one.
          const place = latest.current
          if (place && !stillBefore(chapters, place, opened.id)) return
          if (got.arm === "on" && got.cards.length > 0) setPretest({ chapter: opened, cards: got.cards })
        })
        // A pretest that cannot start leaves reading as it was; nothing to tell the reader.
        .catch(() => undefined)
    },
    [data, documentId],
  )

  const close = useCallback(() => setPretest(null), [])

  return { pretest, reach, close }
}
