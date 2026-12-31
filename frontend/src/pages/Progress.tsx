import { useEffect, useState } from "react"
import { ArrowLeft, BookOpen, CheckCircle2, Clock, StickyNote, Target, Sparkles, Loader2 } from "lucide-react"
import { useBackNavigation } from "@/hooks/useBackNavigation"
import { humanizeTitle } from "@/lib/humanizeTitle"
import { Badge, type BadgeVariant } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { SectionHeading } from "@/components/ui/heading"
import { Select } from "@/components/ui/input"
import { Notice } from "@/components/ui/notice"
import { cn } from "@/lib/utils"
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts"
import { Skeleton } from "@/components/ui/skeleton"
import { MetricCard } from "./Progress/MetricCard"
import { StudyHabitsSection } from "@/components/StudyHabitsSection"
import { logger } from "@/lib/logger"
import { apiGet, apiPost } from "@/lib/apiClient"
import { GoalsList } from "@/components/goals/GoalsList"
import type { DocListItem } from "./Study"
import type { components } from "@/types/api"
import { CHART_GRID, CHART_TICK, ChartTooltip, chartColor } from "@/components/ui/chart-tooltip"

type DailyHistoryItem = components["schemas"]["DailyHistoryItem"]
type ProgressSummary = components["schemas"]["ProgressSummaryResponse"]


type NotesTimeline = components["schemas"]["NotesTimelineResponse"]

const fetchStudyHistory = (days: number): Promise<DailyHistoryItem[]> =>
  apiGet<DailyHistoryItem[]>("/study/history", {
    days,
    tz_offset_minutes: new Date().getTimezoneOffset(),
  })

// /monitoring/overview used to serve the Documents count. `monitoring` is a
// full-mode surface, so in every shipped build (all of which run
// LUMINARY_MODE=public) that request 404'd and the card rendered a confident 0.
const fetchProgressSummary = (): Promise<ProgressSummary> =>
  apiGet<ProgressSummary>("/progress/summary", {
    tz_offset_minutes: new Date().getTimezoneOffset(),
  })

async function fetchDocList(): Promise<DocListItem[]> {
  try {
    const data = await apiGet<{ items: DocListItem[] }>("/documents", {
      sort: "newest",
      page: 1,
      page_size: 100,
    })
    return data.items ?? []
  } catch {
    return []
  }
}

// Counting notes by downloading them cannot be right at any page size: no cap
// is large enough to be a count, and any cap reports a smaller library as a
// fact. Both numbers come from the server, which counts in SQL.
const fetchNotesTimeline = (): Promise<NotesTimeline> =>
  apiGet<NotesTimeline>("/progress/notes-timeline", {
    tz_offset_minutes: new Date().getTimezoneOffset(),
  })

function SectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  )
}

function SectionError({ name }: { name: string }) {
  return <Notice tone="negative">Could not load {name}.</Notice>
}

/** A dashed placeholder where a chart or list has nothing to show yet. */
function SectionEmpty({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex min-h-16 items-center justify-center rounded-lg border border-dashed border-hairline px-4 py-3 text-center text-ui text-ink-2">
      {children}
    </p>
  )
}

function KnowledgeGapScanner({ docs }: { docs: DocListItem[] }) {
  const [selectedDoc, setSelectedDoc] = useState<string>("")
  const [selectedSec, setSelectedSec] = useState<string>("")
  const [sections, setSections] = useState<{id: string, heading: string}[]>([])
  const [analyzing, setAnalyzing] = useState(false)
  const [gaps, setGaps] = useState<string[] | null>(null)

  useEffect(() => {
    if (!selectedDoc) {
      setSections([])
      return
    }
    apiGet<{ sections?: { id: string; heading: string }[] }>(
      `/documents/${selectedDoc}`,
    )
      .then(d => {
        setSections(d.sections || [])
        if (d.sections && d.sections.length > 0) {
          setSelectedSec(d.sections[0].id)
        }
      })
      .catch(() => setSections([]))
  }, [selectedDoc])

  const handleScan = async () => {
    if (!selectedDoc || !selectedSec) return
    setAnalyzing(true)
    setGaps(null)
    try {
      const data = await apiPost<{ gaps: string[] }>("/notes/gap-detect", {
        document_id: selectedDoc,
        section_id: selectedSec,
      })
      setGaps(data.gaps)
    } catch {
      setGaps([])
    } finally {
      setAnalyzing(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title="Knowledge gap scanner" />
      <div className="flex flex-col gap-4 rounded-lg border border-hairline bg-raised p-4">
        <p className="text-ui text-ink-2">Compares your notes on a section with its text and lists what they miss.</p>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex flex-1 flex-col gap-1.5">
            <span className="lum-eyebrow">Document</span>
            <Select value={selectedDoc} onChange={(e) => setSelectedDoc(e.target.value)}>
              <option value="">Select a document</option>
              {docs.map(d => <option key={d.id} value={d.id}>{humanizeTitle(d.title)}</option>)}
            </Select>
          </label>

          {selectedDoc && sections.length > 0 && (
            <label className="flex flex-1 flex-col gap-1.5">
              <span className="lum-eyebrow">Section</span>
              <Select value={selectedSec} onChange={(e) => setSelectedSec(e.target.value)}>
                <option value="">Select a section</option>
                {sections.map(s => <option key={s.id} value={s.id}>{s.heading || `Section ${s.id}`}</option>)}
              </Select>
            </label>
          )}

          <Button
            variant="primary"
            size="md"
            onClick={handleScan}
            disabled={!selectedDoc || !selectedSec || analyzing}
          >
            {analyzing ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden />}
            Find gaps
          </Button>
        </div>

        {gaps && (
          <div className="flex flex-col gap-2 border-t border-hairline pt-3">
            {gaps.length === 0 ? (
              <p className="text-ui text-positive-fg">Your notes cover the key concepts in this section.</p>
            ) : (
              <>
                <h3 className="text-ui font-semibold text-ink-1">Missing from your notes</h3>
                <ul className="flex list-disc flex-col gap-1.5 pl-5 text-body text-ink-1 marker:text-ink-3">
                  {gaps.map((gap, i) => <li key={i}>{gap}</li>)}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

interface CalibrationStats {
  overall_match_rate: number | null
  total_predictions: number
  weeks: { week_start: string; total: number; matched: number; match_rate: number }[]
}

function CalibrationWidget() {
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<CalibrationStats | null>(null)

  useEffect(() => {
    let cancelled = false
    apiGet<CalibrationStats>("/study/calibration-stats")
      .then((d) => { if (!cancelled) { setStats(d); setLoading(false) } })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  if (loading) return <SectionSkeleton rows={2} />
  if (!stats || stats.total_predictions === 0) {
    return <SectionEmpty>Make a few predictions to see your calibration here.</SectionEmpty>
  }

  const overallPct = stats.overall_match_rate !== null
    ? Math.round(stats.overall_match_rate * 100)
    : null

  const chartData = stats.weeks.map((w) => ({
    week: w.week_start.slice(5),
    match_rate: Math.round(w.match_rate * 100),
  }))

  const verdict: [string, BadgeVariant] =
    overallPct !== null && overallPct >= 70
      ? ["Well calibrated", "positive"]
      : overallPct !== null && overallPct >= 50
        ? ["Getting there", "caution"]
        : ["Needs attention", "negative"]

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-hairline bg-raised p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-body font-medium text-ink-1">
            {overallPct !== null ? `${overallPct}% prediction accuracy` : "—"}
          </span>
          <span className="text-caption text-ink-2">
            {stats.total_predictions} graded prediction{stats.total_predictions !== 1 ? "s" : ""}
          </span>
        </div>
        <Badge variant={verdict[1]}>{verdict[0]}</Badge>
      </div>
      {chartData.length > 1 && (
        <ResponsiveContainer width="100%" height={100}>
          <LineChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid {...CHART_GRID} />
            <XAxis dataKey="week" tick={CHART_TICK} />
            <YAxis domain={[0, 100]} unit="%" width={40} tick={CHART_TICK} />
            <ChartTooltip formatter={(v) => [`${String(v)}%`, "Match rate"]} />
            <Line type="monotone" dataKey="match_rate" stroke={chartColor(1)} strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  )
}

export default function Progress() {
  const { canGoBack, backLabel, goBack } = useBackNavigation()
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState(false)
  const [history, setHistory] = useState<DailyHistoryItem[]>([])

  const [summaryLoading, setSummaryLoading] = useState(true)
  const [summary, setSummary] = useState<ProgressSummary | null>(null)

  const [notesLoading, setNotesLoading] = useState(true)
  const [notesError, setNotesError] = useState(false)
  const [notesTimeline, setNotesTimeline] = useState<NotesTimeline | null>(null)

  const [docsLoading, setDocsLoading] = useState(true)
  const [docList, setDocList] = useState<DocListItem[]>([])

  useEffect(() => {
    let cancelled = false

    fetchStudyHistory(30)
      .then((d) => {
        if (!cancelled) {
          setHistory(d)
          setHistoryLoading(false)
        }
      })
      .catch((e: unknown) => {
        logger.warn("[Progress] study/history failed", e)
        if (!cancelled) {
          setHistoryLoading(false)
          setHistoryError(true)
        }
      })

    fetchProgressSummary()
      .then((d) => {
        if (!cancelled) {
          setSummary(d)
          setSummaryLoading(false)
        }
      })
      .catch((e: unknown) => {
        logger.warn("[Progress] progress/summary failed", e)
        if (!cancelled) setSummaryLoading(false)
      })

    fetchNotesTimeline()
      .then((d) => {
        if (!cancelled) {
          setNotesTimeline(d)
          setNotesLoading(false)
        }
      })
      .catch((e: unknown) => {
        logger.warn("[Progress] notes failed", e)
        if (!cancelled) {
          setNotesLoading(false)
          setNotesError(true)
        }
      })

    fetchDocList()
      .then((d) => {
        if (!cancelled) {
          setDocList(d)
          setDocsLoading(false)
        }
      })
      .catch((e: unknown) => {
        logger.warn("[Progress] documents failed", e)
        if (!cancelled) setDocsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  // No streak is derived here: this 30-day window reads 0 before today's first review and
  // truncates longer runs. StudyHabitsSection shows the stored one.
  const hasAnyStudy = history.some((d) => d.cards_reviewed > 0)

  // Chart data: last 30 days, fill in missing dates with 0
  const activityData = buildActivityData(history, 30)
  const notesOverTimeData = notesTimeline?.points ?? []

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-5 sm:px-6 sm:py-8">
      {/* The phone nav already names the page; without a back button the row is dropped there. */}
      <div className={cn("flex items-center gap-3", !canGoBack && "max-sm:sr-only")}>
        {canGoBack && (
          <Button variant="ghost" onClick={goBack} className="h-7 gap-1.5 px-2 text-caption [&_svg]:size-3">
            <ArrowLeft aria-hidden />
            {backLabel}
          </Button>
        )}
        <h1 className="text-h2 font-semibold text-ink-1 max-sm:sr-only">Progress</h1>
      </div>

      {!historyLoading && !hasAnyStudy && (
        <EmptyState
          icon={Target}
          title="Start studying to see your progress"
          hint="Open Study, pick a document and start a session."
          className="rounded-lg border border-dashed border-hairline"
        />
      )}

      {/* Every card carries its definition, basis and sample size from /progress/summary. No
          composite "mastery score": it read 90% after one session and no reader could check it. */}
      <section className="flex flex-col gap-3">
        <div>
          <SectionHeading title="Measured" />
          <p className="text-caption text-ink-2">Counted from what you did. The info button shows how.</p>
        </div>
        <div className="grid grid-cols-2 items-start gap-2 sm:grid-cols-3 sm:gap-3">
          <MetricCard label="Retention (30d)" metric={summary?.retention_30d} icon={Target} loading={summaryLoading} />
          <MetricCard label="Cards mastered" metric={summary?.mature_cards} icon={BookOpen} loading={summaryLoading} />
          <MetricCard label="Due today" metric={summary?.due_today} icon={Target} loading={summaryLoading} />
          <MetricCard label="Reviews (30d)" metric={summary?.reviews_30d} icon={BookOpen} loading={summaryLoading} />
          <MetricCard label="Time in Luminary (7d)" metric={summary?.time_on_luminary} icon={Clock} loading={summaryLoading} />
          <MetricCard label="Active days (7d)" metric={summary?.active_days} icon={CheckCircle2} loading={summaryLoading} />
          <MetricCard label="Gaps closed" metric={summary?.gaps_closed} icon={CheckCircle2} loading={summaryLoading} />
          <MetricCard label="Documents" metric={summary?.documents} icon={BookOpen} loading={summaryLoading} />
          <MetricCard label="Notes" metric={summary?.notes} icon={StickyNote} loading={summaryLoading} />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading title="Study activity, last 30 days" />
        {historyError ? (
          <SectionError name="study activity" />
        ) : historyLoading ? (
          <SectionSkeleton rows={4} />
        ) : activityData.length === 0 || !hasAnyStudy ? (
          <SectionEmpty>No study sessions yet.</SectionEmpty>
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={activityData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...CHART_GRID} vertical={false} />
              <XAxis dataKey="date" tick={CHART_TICK} minTickGap={16} />
              <YAxis allowDecimals={false} width={32} tick={CHART_TICK} />
              <ChartTooltip />
              <Bar dataKey="cards_reviewed" name="Cards reviewed" fill={chartColor(1)} radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading title="Prediction calibration" />
        <CalibrationWidget />
      </section>

      <StudyHabitsSection />

      {(notesError || notesOverTimeData.length > 0) && (
        <section className="flex flex-col gap-3">
          <SectionHeading title="Notes over time" />
          {notesError ? (
            <SectionError name="notes over time" />
          ) : notesLoading ? (
            <SectionSkeleton rows={3} />
          ) : (
            <ResponsiveContainer width="100%" height={160}>
              <BarChart data={notesOverTimeData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid {...CHART_GRID} vertical={false} />
                <XAxis dataKey="month" tick={CHART_TICK} minTickGap={16} />
                <YAxis allowDecimals={false} width={32} tick={CHART_TICK} />
                <ChartTooltip />
                <Bar dataKey="count" name="Notes" fill={chartColor(3)} radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </section>
      )}

      {!docsLoading && docList.length > 0 && <KnowledgeGapScanner docs={docList} />}

      <GoalsList />
    </div>
  )
}

/**
 * Format a Date as a local-time YYYY-MM-DD key (not UTC). Matches the
 * backend's `/study/history` bucketing when called with tz_offset_minutes.
 */
function localDateKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}


function buildActivityData(
  history: DailyHistoryItem[],
  days: number,
): { date: string; cards_reviewed: number }[] {
  const map = new Map(history.map((h) => [h.date, h.cards_reviewed]))
  const result: { date: string; cards_reviewed: number }[] = []
  const cursor = new Date()
  cursor.setHours(0, 0, 0, 0)
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(cursor)
    d.setDate(d.getDate() - i)
    const key = localDateKey(d)
    result.push({ date: key.slice(5), cards_reviewed: map.get(key) ?? 0 })
  }
  return result
}
