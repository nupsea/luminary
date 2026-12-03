import { useQuery } from "@tanstack/react-query"
import { Flame, Trophy, Zap, Timer } from "lucide-react"
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts"
import { SectionHeading } from "@/components/ui/heading"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { apiGet } from "@/lib/apiClient"
import { cn } from "@/lib/utils"
import { CHART_GRID, CHART_TICK, ChartTooltip, chartColor } from "@/components/ui/chart-tooltip"

// Types

// These shapes stay inline: the /engagement/* endpoints
// declare `-> dict` in the router so there is no generated schema to
// alias against. Match the runtime payload by eye until those
// endpoints adopt typed response models.

interface XPHistoryItem {
  date: string
  xp: number
}

interface XPSummary {
  total_xp: number
  level: number
  xp_to_next_level: number
  today_xp: number
}

interface StreakData {
  current_streak: number
  longest_streak: number
  studied_today: boolean
  freezes_available: number
}

interface Achievement {
  key: string
  title: string
  description: string
  icon_name: string
  category: string
  progress_current: number
  progress_target: number
  unlocked_at: string | null
}

interface FocusStats {
  total_sessions: number
  completed_sessions: number
  completion_rate: number
  total_focus_minutes: number
  avg_duration_minutes: number
  days: number
}

// Fetchers

// Browser tz offset in minutes (positive west of UTC). Re-read per call so
// fixtures / DST transitions get the current value rather than a stale one
// captured at module load.
const tzOffset = (): number => new Date().getTimezoneOffset()

async function fetchXPHistory(): Promise<XPHistoryItem[]> {
  try {
    return await apiGet<XPHistoryItem[]>("/engagement/xp/history", {
      days: 30,
      tz_offset_minutes: tzOffset(),
    })
  } catch {
    return []
  }
}

const fetchXPSummary = (): Promise<XPSummary> =>
  apiGet<XPSummary>("/engagement/xp", { tz_offset_minutes: tzOffset() })

const fetchStreak = (): Promise<StreakData> =>
  apiGet<StreakData>("/engagement/streak", { tz_offset_minutes: tzOffset() })

async function fetchAchievements(): Promise<Achievement[]> {
  try {
    return await apiGet<Achievement[]>("/engagement/achievements")
  } catch {
    return []
  }
}

const fetchFocusStats = (): Promise<FocusStats> =>
  apiGet<FocusStats>("/engagement/focus/stats", {
    days: 7,
    tz_offset_minutes: tzOffset(),
  })

// Icon map for achievements

const ICON_MAP: Record<string, typeof Trophy> = {
  flame: Flame,
  zap: Zap,
  trophy: Trophy,
  timer: Timer,
  "sticky-note": Trophy,
}

// Component

export function StudyHabitsSection() {
  const { data: xpHistory, isLoading: historyLoading } = useQuery({
    queryKey: ["engagement-xp-history"],
    queryFn: fetchXPHistory,
    staleTime: 60_000,
  })

  const { data: xp } = useQuery({
    queryKey: ["engagement-xp"],
    queryFn: fetchXPSummary,
    staleTime: 60_000,
  })

  const { data: streak } = useQuery({
    queryKey: ["engagement-streak"],
    queryFn: fetchStreak,
    staleTime: 60_000,
  })

  const { data: achievements, isLoading: achievementsLoading } = useQuery({
    queryKey: ["engagement-achievements"],
    queryFn: fetchAchievements,
    staleTime: 120_000,
  })

  const { data: focusStats } = useQuery({
    queryKey: ["engagement-focus-stats"],
    queryFn: fetchFocusStats,
    staleTime: 60_000,
  })

  // Chart data: trim date to MM-DD for display
  const chartData = (xpHistory ?? []).map((d) => ({
    date: d.date.slice(5),
    xp: d.xp,
  }))

  const unlockedCount = achievements?.filter((a) => a.unlocked_at).length ?? 0
  const totalCount = achievements?.length ?? 0

  return (
    <>
      {/* Kept deliberately apart from the measured numbers above. A streak, a
          level and a badge are devices for showing up; none of them measures
          how much you know, and presenting them beside retention invites the
          reader to treat them as if they did. */}
      <section className="flex flex-col gap-3">
        <div>
          <SectionHeading title="Motivation" />
          <p className="text-caption text-ink-2">These track showing up, not what you have learned.</p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          <QuickStat
            icon={Flame}
            label="Streak"
            value={`${streak?.current_streak ?? 0}d`}
            sub={`Best ${streak?.longest_streak ?? 0}d`}
          />
          <QuickStat icon={Zap} label="Level" value={`${xp?.level ?? 0}`} sub={`${xp?.total_xp ?? 0} XP`} />
          <QuickStat
            icon={Timer}
            label="Focus (7d)"
            value={`${Math.round(focusStats?.total_focus_minutes ?? 0)}m`}
            sub={`${focusStats?.completed_sessions ?? 0} sessions`}
          />
          <QuickStat icon={Trophy} label="Achievements" value={`${unlockedCount}/${totalCount}`} sub="unlocked" />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading
          title="XP, last 30 days"
          action={xp ? <span className="text-caption tabular-nums text-ink-2">+{xp.today_xp} today</span> : null}
        />
        {historyLoading ? (
          <div className="flex flex-col gap-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : chartData.every((d) => d.xp === 0) ? (
          <Placeholder>No XP yet. Review cards or write notes to earn it.</Placeholder>
        ) : (
          <ResponsiveContainer width="100%" height={180}>
            <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid {...CHART_GRID} vertical={false} />
              <XAxis dataKey="date" tick={CHART_TICK} minTickGap={16} />
              <YAxis allowDecimals={false} width={32} tick={CHART_TICK} />
              <ChartTooltip />
              <Bar dataKey="xp" name="XP" fill={chartColor(4)} radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <SectionHeading title="Achievements" />
        {achievementsLoading ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-lg" />
            ))}
          </div>
        ) : !achievements || achievements.length === 0 ? (
          <Placeholder>No achievements yet.</Placeholder>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
            {achievements.map((ach) => (
              <AchievementCard key={ach.key} achievement={ach} />
            ))}
          </div>
        )}
      </section>
    </>
  )
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex min-h-16 items-center justify-center rounded-lg border border-dashed border-hairline px-4 py-3 text-center text-ui text-ink-2">
      {children}
    </p>
  )
}

function QuickStat({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: typeof Trophy
  label: string
  value: string
  sub: string
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-hairline bg-raised px-3 py-2.5 sm:px-4 sm:py-3">
      <div className="flex items-center gap-2">
        <Icon aria-hidden className="size-4 text-ink-3" />
        <span className="lum-eyebrow">{label}</span>
      </div>
      <span className="text-h3 font-semibold tabular-nums text-ink-1">{value}</span>
      <span className="text-caption text-ink-2">{sub}</span>
    </div>
  )
}

function AchievementCard({ achievement: ach }: { achievement: Achievement }) {
  const unlocked = ach.unlocked_at !== null
  const Icon = ICON_MAP[ach.icon_name] ?? Trophy
  const pct = ach.progress_target > 0
    ? Math.min(100, Math.round((ach.progress_current / ach.progress_target) * 100))
    : 0

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border px-3 py-2.5",
        unlocked ? "border-line-strong bg-raised" : "border-hairline bg-sunken",
      )}
      title={ach.description}
    >
      <div className="flex items-center gap-2">
        <Icon aria-hidden className={cn("size-4 shrink-0", unlocked ? "text-ink-1" : "text-ink-3")} />
        <span className={cn("text-ui font-semibold", unlocked ? "text-ink-1" : "text-ink-2")}>{ach.title}</span>
      </div>
      {/* The title says enough on a phone; the description would double each card's height. */}
      <p className="hidden text-caption text-ink-2 sm:block">{ach.description}</p>
      {unlocked ? (
        <span className="text-caption text-ink-2">Unlocked {new Date(ach.unlocked_at!).toLocaleDateString()}</span>
      ) : (
        <div className="flex items-center gap-2">
          <Progress value={pct} label={`${ach.title} progress`} className="h-1 flex-1" />
          <span className="text-caption tabular-nums text-ink-2">
            {ach.progress_current}/{ach.progress_target}
          </span>
        </div>
      )}
    </div>
  )
}
