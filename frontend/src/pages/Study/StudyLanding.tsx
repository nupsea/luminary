/**
 * Study landing (DS3): today's finish line, the ways to practise, and every shelf with its due,
 * new and mature counts. Due means reviews only; unseen cards are counted apart (I-83).
 */

import { useQuery } from "@tanstack/react-query"
import { ArrowRight, Brain, ChevronRight, Clock, Library, MessageSquareQuote } from "lucide-react"

import { SessionManager } from "@/components/SessionManager"
import { FLASHCARD_CARD_LIMIT } from "@/components/StudySession"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { SectionHeading } from "@/components/ui/heading"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { StatPill } from "@/components/ui/stat-pill"
import { cardsToday, fetchDueCount } from "@/lib/dueCount"
import { humanizeTitle } from "@/lib/humanizeTitle"
import {
  type ShelfItem,
  daysStudied,
  doneToday,
  fetchShelves,
  fetchStudySettings,
  fetchWeekHistory,
  finishLine,
  heldText,
  libraryTotals,
  maturePct,
} from "@/lib/studyToday"

const MINUTES_PER_CARD = 0.9

interface StudyLandingProps {
  onRecall: () => void
  onExplain: () => void
  onOpenShelf: (shelf: ShelfItem) => void
  onResume: (sessionId: string, documentId: string | null, collectionId: string | null, mode: string) => void
}

export function StudyLanding({ onRecall, onExplain, onOpenShelf, onResume }: StudyLandingProps) {
  const due = useQuery({ queryKey: ["study-due-count"], queryFn: fetchDueCount, staleTime: 30_000 })
  const shelves = useQuery({ queryKey: ["study-shelves"], queryFn: fetchShelves, staleTime: 30_000 })
  const week = useQuery({ queryKey: ["study-week-history"], queryFn: fetchWeekHistory, staleTime: 60_000 })
  const settings = useQuery({ queryKey: ["study-settings"], queryFn: fetchStudySettings, staleTime: 60_000 })

  const now = new Date()
  const queued = cardsToday(due.data)
  const library = libraryTotals(shelves.data ?? [])
  const goal = settings.data?.days_per_week

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap gap-1.5" aria-label="Your cards">
        {due.data ? (
          <>
            <StatPill value={due.data.due_today} label="due" tip="Reviewed cards whose next date has come" />
            <StatPill
              value={due.data.new_available}
              label="new"
              tip={`Never-seen cards. ${due.data.new_per_day} join a day; set it in Settings`}
            />
          </>
        ) : (
          <Skeleton className="h-7 w-32 rounded-full" />
        )}
        {shelves.data && library.cards > 0 && (
          <StatPill value={`${maturePct(library.cards, library.mature)}%`} label="mature" tip="Cards held for 3 weeks or more" />
        )}
        {week.data && goal && (
          <StatPill
            value={`${daysStudied(week.data, now)}/${goal}`}
            label="days"
            tip={`Days studied in the last seven, against your goal of ${goal}`}
          />
        )}
      </div>

      <TodayPanel
        loading={due.isLoading}
        failed={due.isError}
        queued={queued}
        done={week.data ? doneToday(week.data, now) : 0}
        reviews={due.data?.due_today ?? 0}
        fresh={due.data?.new_today ?? 0}
        onContinue={onRecall}
      />

      <section aria-labelledby="practise-h" className="flex flex-col gap-2">
        <h2 id="practise-h" className="text-eyebrow font-bold uppercase text-ink-2">Practise</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <PractiseTile
            icon={Brain}
            tint="text-mode-recall"
            name="Recall"
            detail={due.data ? `${queued} today` : "Flashcards"}
            tip="Flashcards: answer from memory, then rate it"
            onClick={onRecall}
          />
          <PractiseTile
            icon={MessageSquareQuote}
            tint="text-mode-explain"
            name="Explain"
            detail="Teach it back"
            tip="Explain a card in your own words, graded against the passage"
            onClick={onExplain}
          />
        </div>
      </section>

      <section aria-labelledby="shelves-h" className="flex flex-col gap-2">
        <SectionHeading id="shelves-h" title="Shelves" count={shelves.data?.length} />
        <Shelves query={shelves} onOpen={onOpenShelf} />
      </section>

      <SessionManager onContinue={onResume} />
    </div>
  )
}

function TodayPanel({
  loading,
  failed,
  queued,
  done,
  reviews,
  fresh,
  onContinue,
}: {
  loading: boolean
  failed: boolean
  queued: number
  done: number
  reviews: number
  fresh: number
  onContinue: () => void
}) {
  const line = finishLine(done, queued)
  const session = Math.min(FLASHCARD_CARD_LIMIT, queued)
  const minutes = Math.max(1, Math.round(queued * MINUTES_PER_CARD))
  const parts = [reviews > 0 && `${reviews} review${reviews === 1 ? "" : "s"}`, fresh > 0 && `${fresh} new`].filter(Boolean)

  return (
    <section
      aria-labelledby="today-h"
      className="flex flex-wrap items-center gap-4 rounded-lg border border-line-strong bg-sunken p-4"
    >
      <Clock aria-hidden className="size-[18px] text-ink-2" />
      <div className="flex min-w-0 flex-[999_1_280px] flex-col gap-0.5">
        <h2 id="today-h" className="text-eyebrow font-bold uppercase text-ink-1">Today</h2>
        {loading ? (
          <Skeleton className="h-4 w-48" />
        ) : failed ? (
          <span className="text-ui text-negative-fg">Could not count today's cards.</span>
        ) : queued === 0 ? (
          <span className="text-ui text-ink-1">Done for today{done > 0 ? ` · ${done} cards reviewed` : ""}</span>
        ) : (
          <span className="text-ui text-ink-1">{parts.join(" · ")}</span>
        )}
      </div>
      {!loading && !failed && line.total > 0 && (
        <div className="flex flex-[1_1_140px] items-center gap-2.5" title={`${done} of ${line.total} done`}>
          <Progress value={line.pct} label="Today's cards done" className="h-[3px]" />
          {queued > 0 && <span className="whitespace-nowrap text-ui text-ink-2">~{minutes} min</span>}
        </div>
      )}
      {queued > 0 && (
        <Button variant="primary" onClick={onContinue} title={`A ${session}-card session`}>
          {done > 0 ? "Continue" : "Start"} <ArrowRight aria-hidden />
        </Button>
      )}
    </section>
  )
}

function PractiseTile({
  icon: Icon,
  tint,
  name,
  detail,
  tip,
  onClick,
}: {
  icon: typeof Brain
  tint: string
  name: string
  detail: string
  tip: string
  onClick: () => void
}) {
  return (
    <Button
      onClick={onClick}
      title={tip}
      className="h-auto justify-start gap-3 rounded-lg p-4 text-left [&_svg]:size-[17px]"
    >
      <span className={`flex size-[34px] items-center justify-center rounded-lg border border-hairline ${tint}`}>
        <Icon aria-hidden />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-body font-semibold text-ink-1">{name}</span>
        <span className="text-ui font-normal text-ink-2">{detail}</span>
      </span>
    </Button>
  )
}

function Shelves({
  query,
  onOpen,
}: {
  query: { data?: ShelfItem[]; isLoading: boolean; isError: boolean }
  onOpen: (shelf: ShelfItem) => void
}) {
  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full" />)}
      </div>
    )
  }
  if (query.isError) return <p className="text-ui text-negative-fg">Could not load your shelves.</p>
  const shelves = query.data ?? []
  if (shelves.length === 0) {
    return <EmptyState icon={Library} title="No cards yet" hint="Open a book in Library and its cards appear here." />
  }
  return (
    <ul className="overflow-hidden rounded-lg border border-hairline">
      {shelves.map((s) => {
        const pct = maturePct(s.cards, s.mature)
        return (
          <li key={`${s.kind}-${s.id}`} className="border-t border-hairline first:border-t-0">
            <Button
              variant="ghost"
              onClick={() => onOpen(s)}
              className="grid h-auto min-h-11 w-full grid-cols-[minmax(0,1fr)_auto_auto_14px] gap-3 rounded-none px-4 py-3 text-left font-normal text-ui sm:grid-cols-[minmax(0,2.4fr)_minmax(90px,1.2fr)_70px_70px_14px] sm:gap-4 [&_svg]:size-3.5"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-semibold text-ink-1">{humanizeTitle(s.name)}</span>
                  <Badge variant={s.kind === "collection" ? "info" : "neutral"} className="shrink-0">
                    {s.kind === "collection" ? "Collection" : "Book"}
                  </Badge>
                </span>
                {/* Neither due nor new, so without this a shelf of them read as empty. */}
                {s.held ? (
                  <span className="truncate text-caption text-ink-3">{heldText(s.held)}</span>
                ) : null}
              </span>
              {/* A phone keeps the name and the counts; the mature bar needs the width. */}
              <span title={`${pct}% mature`} className="hidden sm:block">
                <Progress value={pct} label={`${humanizeTitle(s.name)}: ${pct}% mature`} className="h-[3px]" />
              </span>
              <span className="text-right">
                <span className="font-semibold tabular-nums text-ink-1">{s.due}</span> <span className="text-ink-2">due</span>
              </span>
              <span className="text-right tabular-nums text-ink-2">{s.new} new</span>
              <ChevronRight aria-hidden className="text-ink-3" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
