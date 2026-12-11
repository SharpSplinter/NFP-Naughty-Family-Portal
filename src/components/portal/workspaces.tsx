import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ActionButton, DataTableFrame, EmptyState, WorkspaceHeader, WorkspaceTabs } from "./ui-primitives"
import { DiscordDmSettingsCard } from "./discord-dm-settings"
import { calculateHalloweenBoosterCooldown, calculateHalloweenDashboardBoostersReceived, calculateHalloweenDashboardBoostersUsed, calculateHalloweenEffectiveProcRate, calculateHalloweenRevitalizeProcRate, calculateHalloweenTreatMultiplierEligibleAwards, type HalloweenEventMetrics } from "../../lib/halloween/metrics"
import type { HalloweenExchangeMarketValue } from "../../lib/halloween/market-value"
import { filterAndSortWeeklyMembers, type WeeklyLeaderboardDirection, type WeeklyLeaderboardParticipationFilter, type WeeklyLeaderboardSortKey, type WeeklyLeaderboardStatusFilter } from "../../lib/faction-performance/leaderboard"
import { isFallenFactionStatus } from "../../lib/faction-performance/activity"

type SavedCompanySummary = {
  company_id: string
  company_name: string | null
  company_type: string | null
  fetched_at: string
  key_last_four?: string | null
  key_updated_at?: string | null
  has_api_key?: boolean
  uses_portal_key?: boolean
  can_remove_key?: boolean
}

type HalloweenMemberEventWindow = {
  configured: boolean
  startMinuteOfDay: number | null
  startTime: string | null
  startAt: string | null
  endAt: string | null
  requiresConfirmation?: boolean
  source?: string
}

type HalloweenLiveMember = {
  playerId: string
  playerName: string
  eventWindowConfigured: boolean
  startTime: string | null
  eventStartAt: string | null
  eventEndAt: string | null
  currentTreats: number | null
  totalTreats: number | null
  upgradesUnlocked: number | null
  upgrades: unknown[] | null
  capturedAt: string | null
  snapshotKind: string | null
  sourceTimestamp: number | null
  coverage: string
}

type HalloweenLivePayload = {
  event: { eventYear: number; startAt: string; endAt: string; liveCollectionEnabled: number }
  myWindow: HalloweenMemberEventWindow | null
  leaderboard: HalloweenLiveMember[]
  mySnapshot: HalloweenLiveMember | null
}

type HalloweenArchiveMember = {
  playerId: string
  playerName: string
  eventWindowConfigured?: boolean
  startTime?: string | null
  keyConnected: boolean
  collectionStatus: string
  attackMetricsStatus?: string
  attackOutcomesStatus?: string
  pagesCollected: number
  logsCollected: number
  totalHits: number | null
  lastCollectedAt: string | null
  coverage: string
  completedEventYears?: number[]
  recordedEventYears?: number[]
}

type HalloweenArchivePayload = {
  event: { eventYear: number; startAt: string; endAt: string } | null
  events: Array<{ eventYear: number; startAt: string; endAt: string }>
  eventYears: number[]
  myWindow: HalloweenMemberEventWindow | null
  leaderboard: HalloweenArchiveMember[]
  myCollection: HalloweenArchiveMember | null
  myEventMetrics: HalloweenEventMetrics | null
  myExchangeMarketValue: HalloweenExchangeMarketValue | null
  eventTotals: (HalloweenEventMetrics & { coveredMembers: number; revitalizeCoveredMembers: number; coveredMemberYears?: number; revitalizeCoveredMemberYears?: number }) | null
  memberComparisons: Array<{
    playerId: string
    playerName: string
    totalHits: number | null
    coverage: string
    attackMetricsStatus?: string
    attackOutcomesStatus?: string
    completedEventYears?: number[]
    metrics: HalloweenEventMetrics | null
  }>
}

const halloweenStartTimeOptions = Array.from({ length: 25 }, (_, index) => {
  const totalMinutes = 10 * 60 + index * 15
  return String(Math.floor(totalMinutes / 60)).padStart(2, "0") + ":" + String(totalMinutes % 60).padStart(2, "0")
})

const formatTctDateTime = (value: string) => new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC", dateStyle: "medium", timeStyle: "short", hour12: false,
}).format(new Date(value))
const formatHalloweenMarketMoney = (value: number) => "$" + Math.round(value).toLocaleString()
const formatHalloweenMarketTimestamp = (value: number) => new Date(value * 1000).toLocaleString()

type WorkspaceProps = {
  playerName: string
  playerId: string
  isAdmin: boolean
  loginKeySaved: boolean
  companyKeySaved: boolean
  companies: SavedCompanySummary[]
  onNavigate: (path: string) => void
  onSignOut: () => void
}

const workspaces = [
  { path: "/faction", title: "Faction", description: "Members, activity and weekly rankings" },
  { path: "/company", title: "Company", description: "Income, employees and rankings" },
  { path: "/halloween", title: "Halloween", description: "Event standings and history" },
  { path: "/christmas-town", title: "Christmas Town", description: "Your minigames, chests and rewards" },
  { path: "/training-calculator", title: "Training", description: "Plan gym gains and energy use" },
  { path: "/settings", title: "Settings", description: "API keys and privacy" },
]

export function PortalHome(props: WorkspaceProps) {
  return (
    <main className="portal-page">
      <header className="portal-topbar">
        <a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); props.onNavigate("/") }}>
          <span className="portal-brand-mark">NF</span>
          <span><strong>Naughty Family</strong></span>
        </a>
        <div className="portal-user">
          <span className="portal-user-name">{props.playerName || "Faction member"}</span>
          <button type="button" onClick={props.onSignOut}>Sign out</button>
        </div>
      </header>

      <section className="portal-hero">
        <h1>{props.playerName ? `Welcome back, ${props.playerName}` : "Welcome back"}</h1>
        <p className="portal-status">
          <span>Torn ID {props.playerId || "—"}</span>
          <span><i className={props.loginKeySaved ? "is-connected" : ""} />Login key {props.loginKeySaved ? "connected" : "not saved"}</span>
          <span>Company keys {props.companies.length || (props.companyKeySaved ? 1 : 0)}</span>
          <button type="button" className="portal-inline-link" onClick={() => props.onNavigate("/settings")}>Manage account</button>
        </p>
      </section>

      <nav className="portal-workspaces" aria-label="Workspaces">
        <ul className="portal-list">
          {workspaces.map((workspace) => (
            <li key={workspace.path}>
              <a href={workspace.path} onClick={(event) => { event.preventDefault(); props.onNavigate(workspace.path) }}>
                <strong>{workspace.title}</strong>
                <span>{workspace.description}</span>
              </a>
            </li>
          ))}
          {props.isAdmin && (
            <li>
              <a href="/admin" className="portal-card-admin" onClick={(event) => { event.preventDefault(); props.onNavigate("/admin") }}>
                <strong>Administration</strong>
                <span>Faction setup and integrations</span>
              </a>
            </li>
          )}
        </ul>
      </nav>
    </main>
  )
}

type FactionDirectorSummary = {
  playerId: string
  directorName: string
  companyId: string
  companyName: string
  companyType: string | null
  companyTypeId: number | string | null
  starRating: number | null
  dailyIncome: number | null
  weeklyIncome: number | null
  fetchedAt: string
}

type FactionDirectoryPayload = {
  directors: FactionDirectorSummary[]
  weeklyStarCounts: Array<{ starRating: number; companyCount: number }>
  weeklyStarCountsCapturedAt: string
  generatedAt: string
  source: string
}

type FactionDirectorHistory = {
  director: FactionDirectorSummary
  history: Array<{ day: string; dailyIncome: number | null; weeklyIncome: number | null; dailyProfit: number | null; stockQuantity: number | null; stock: unknown }>
  stockHistoryAvailable: boolean
}

type FactionMemberSummary = {
  playerId: string
  playerName: string
  membershipVerifiedAt: string | null
  companyName: string | null
  companyType: string | null
  companyTypeId: number | string | null
}

type FactionWorkspaceProps = Pick<WorkspaceProps, "playerName" | "onNavigate"> & { apiBase: string; sessionToken: string }

type FactionStatsPayload = {
  factionId: string
  generatedAt: string
  snapshot: { runId: string; capturedAt: string; scheduledAt: string; status: string; returnedStatCount: number } | null
  stats: Array<{ name: string; value: number }>
  missingStatNames: string[]
  unexpectedStatNames: string[]
  collection: { lastSuccessAt: string | null; lastRunId: string | null; lastError: string | null; updatedAt: string } | null
}

type FactionWeeklyMetric =
  | "xantaken" | "lsdtaken" | "drugsused" | "overdosed" | "alcoholused" | "boostersused"
  | "energydrinkused" | "refills" | "statenhancersused" | "networth" | "cantaken"
  | "exttaken" | "kettaken" | "opitaken" | "shrtaken" | "spetaken" | "pcptaken" | "victaken"
type FactionWeeklyRankingMetric = FactionWeeklyMetric | "gymEnergy" | "battleStatsGained" | "battleStatsChangePercent"

type FactionWeeklyBattleStats = {
  battleStatsGained: number | null
  battleStatsChangePercent: number | null
  startingBattleStatsTotal: number | null
  endingBattleStatsTotal: number | null
  battleStatsBaselineCapturedAt: string | null
  battleStatsEndingCapturedAt: string | null
  battleStatsBaselineTimestamp: number | null
  battleStatsEndingTimestamp: number | null
  battleStatsStatus: "complete" | "partial" | "waiting_for_baseline" | "waiting_for_update" | "stale" | "anomaly"
  battleStatsFreshness: "fresh" | "stale" | "unknown" | "future"
  battleStatsAnomaly: boolean
}

type FactionWeeklyMember = {
  userId: string
  name: string
  position: string | null
  level: number | null
  participation: "full_week" | "partial_week" | "unknown"
  status: "complete" | "partial" | "incomplete" | "waiting_for_baseline" | "waiting_for_update" | "anomaly"
  metrics: Record<FactionWeeklyMetric, number | null>
  startingMetrics: Record<FactionWeeklyMetric, number | null>
  endingMetrics: Record<FactionWeeklyMetric, number | null>
  startingGymEnergy: number | null
  endingGymEnergy: number | null
  startingNetworth: number | null
  endingNetworth: number | null
  gymEnergy: number | null
  battleStats: FactionWeeklyBattleStats
  knownMetricCount: number
  anomalyMetrics: FactionWeeklyRankingMetric[]
  rank: number | null
  baselineCapturedAt: string | null
  endingCapturedAt: string | null
  baselineSnapshotId: number | string | null
  endingSnapshotId: number | string | null
  endingIsBoundary: boolean
  gymEnergyBaselineCapturedAt: string | null
  gymEnergyEndingCapturedAt: string | null
  gymEnergyEndingIsBoundary: boolean
}

type FactionWeeklyHistoryOption = {
  weekStartAt: string
  weekEndAt: string
  status: "complete" | "partial"
  memberCount: number
  completeMemberCount: number
  finalizedAt: string
}
type FactionWeeklyHistoryMember = FactionWeeklyMember & {
  endingIsBoundary: boolean
  comparison: {
    previousValue: number | null
    weeklyChange: number | null
    previousRank: number | null
    rankMovement: number | null
  }
}
type FactionWeeklyHistoryPayload = {
  report: { weekStartAt: string; weekEndAt: string; status: string; memberCount: number; completeMemberCount: number; finalizedAt: string }
  comparedReport: { weekStartAt: string; weekEndAt: string; status: string; finalizedAt: string } | null
  selectedMetric: FactionWeeklyRankingMetric
  members: FactionWeeklyHistoryMember[]
}

type FactionWeeklyPayload = {
  generatedAt: string
  week: { startAt: string; endAt: string; secondsRemaining: number; generatedAt: string; transition?: boolean }
  boundary: {
    statsStatus: string
    gymEnergyStatus: string
    statsCompletedAt: string | null
    gymEnergyCompletedAt: string | null
    statsCapturedAt: string | null
    gymEnergyCapturedAt: string | null
    statsTimingDeviationSeconds: number | null
    gymEnergyTimingDeviationSeconds: number | null
    statsLate: boolean | null
    gymEnergyLate: boolean | null
  }
  selectedMetric: FactionWeeklyRankingMetric
  summary: Record<FactionWeeklyMetric, { total: number; knownMembers: number }> & {
    gymEnergy: { total: number; knownMembers: number }
    battleStatsGained: { total: number; knownMembers: number }
    battleStatsChangePercent: { average: number | null; knownMembers: number }
  }
  tornStatsCollection: {
    status: "not_configured" | "awaiting_first_snapshot" | "available"
    lastCapturedAt: string | null
    memberCount: number | null
    battleStatsMemberCount: number | null
    freshBattleStatsMemberCount: number | null
    personalStatsFallbackCount: number | null
    missingPersonalStatsCount: number | null
  }
  completeMembers: number
  totalMembers: number
  members: FactionWeeklyMember[]
}

const factionWeeklyMetricOptions: Array<{ value: FactionWeeklyRankingMetric; label: string }> = [
  { value: "xantaken", label: "Xanax used" },
  { value: "lsdtaken", label: "LSD used" },
  { value: "alcoholused", label: "Alcohol consumed" },
  { value: "boostersused", label: "Boosters used" },
  { value: "energydrinkused", label: "Energy drinks" },
  { value: "refills", label: "Energy refills" },
  { value: "drugsused", label: "Total drugs used" },
  { value: "overdosed", label: "Overdoses" },
  { value: "statenhancersused", label: "Stat enhancers" },
  { value: "networth", label: "Networth change" },
  { value: "battleStatsGained", label: "Battle Stats Gained" },
  { value: "battleStatsChangePercent", label: "% Battle Stat Change" },
  { value: "cantaken", label: "Cannabis" },
  { value: "exttaken", label: "Ecstasy" },
  { value: "kettaken", label: "Ketamine" },
  { value: "opitaken", label: "Opium" },
  { value: "shrtaken", label: "Shrooms" },
  { value: "spetaken", label: "Speed" },
  { value: "pcptaken", label: "PCP" },
  { value: "victaken", label: "Vicodin" },
  { value: "gymEnergy", label: "Gym energy" },
]


type FactionReferenceCategory = "CORE" | "COMBAT" | "PHARMA" | "TRAVEL/CRIME/OTHER" | "RW"
const factionReferenceCategoryLabels: Record<FactionReferenceCategory, string> = { CORE: "Core", COMBAT: "Combat", PHARMA: "Pharma", "TRAVEL/CRIME/OTHER": "Travel, crime and other", RW: "Ranked wars" }
type FactionReferenceMetric = {
  id: string
  label: string
  source: "battleTotal" | "battlePercent" | "weekly" | "networthPercent" | "personal"
  weeklyKey?: string
  aliases?: string[]
  format?: "number" | "percent" | "hours" | "days" | "money"
}
type FactionReferenceWeeklyMember = {
  userId: string
  name: string
  position?: string | null
  metrics?: Record<string, number | null>
  previousRanks?: Record<string, number | null>
  startingNetworth?: number | null
  endingNetworth?: number | null
  networth?: number | null
}
type FactionReferenceBattleMember = {
  userId: string
  name: string
  position?: string | null
  gained?: { total: number } | null
  percentageGained: number | null
  personalStats?: Array<{ label: string; startingAmount: number | null; endingAmount: number | null; weeklyChange: number | null; previousWeeklyChange: number | null; startingDifference: number | null; endingDifference: number | null }>
  source?: { startingCollectionStatus?: string; endingCollectionStatus?: string; startingPersonalStatsFresh?: boolean; endingPersonalStatsFresh?: boolean }
}
type FactionReferenceRankedWar = {
  userId: string
  name: string
  level: number | null
  hitsLast5: number
  hitsLast10: number
  hitsLast5KnownWars: number
  hitsLast10KnownWars: number
  hitsByWar: Record<string, number | null>
}
type FactionReferenceWarColumn = { warId: string; label: string; startedAt: number | null; endedAt: number | null; opponentFactionName: string | null }
type FactionReferenceWeeklyPayload = {
  week: { startAt: string; endAt: string; generatedAt?: string }
  totalMembers: number
  members: FactionReferenceWeeklyMember[]
}
type FactionReferenceBattlePayload = {
  summary?: { memberCount?: number; completeBattleStatsMembers?: number; staleSpyMembers?: number; unknownSpyFreshnessMembers?: number; stalePersonalStatsMembers?: number; battleStatsCoverage?: number; personalStatLabels?: Array<{ label: string; knownMembers: number }> }
  members: FactionReferenceBattleMember[]
  rankings?: {
    totalGained?: Array<{ userId: string; previousRank: number | null }>
    percentageGained?: Array<{ userId: string; previousRank: number | null }>
  }
}
type FactionReferenceWarPayload = {
  generatedAt: string
  wars: FactionReferenceWarColumn[]
  members: FactionReferenceRankedWar[]
  summary?: { memberCount?: number; warCount?: number; requestedWarCount?: number; failedWarIds?: string[]; status?: string }
  cache?: { status?: string; capturedAt?: string | null; warning?: string }
}

const factionReferenceCategories: Record<Exclude<FactionReferenceCategory, "RW">, FactionReferenceMetric[]> = {
  CORE: [
    { id: "battleTotal", label: "Battle stats gained", source: "battleTotal", format: "number" },
    { id: "battlePercent", label: "Battle stats change (%)", source: "battlePercent", format: "percent" },
    { id: "networth", label: "Networth gained", source: "weekly", weeklyKey: "networth", format: "money" },
    { id: "networthPercent", label: "Networth change (%)", source: "networthPercent", format: "percent" },
    { id: "activityHours", label: "Hours active", source: "personal", aliases: ["activityhrs", "activityhours", "hoursofactivity", "hoursactive", "activitytime"], format: "hours" },
    { id: "activeDays", label: "Active day streak", source: "personal", aliases: ["activedaysstreak", "consecutivedaysactive", "activedays"], format: "days" },
  ],
  COMBAT: [
    { id: "attacksWon", label: "Attacks won", source: "personal", aliases: ["attackswon", "attacksvictories"] },
    { id: "defendsWon", label: "Defends won", source: "personal", aliases: ["defendswon", "defenceswon", "defenseswon", "defends"] },
    { id: "respectGained", label: "Respect gained", source: "personal", aliases: ["respectgained", "respectearned", "respectforfaction", "attacksrespect"] },
    { id: "rankedWarHits", label: "Ranked war hits", source: "personal", aliases: ["rankedwarhits", "rankedwarattacks", "rankedhits"] },
    { id: "mugged", label: "Mugs", source: "personal", aliases: ["attacksmug", "mugged", "mugs", "muggings"] },
  ],
  PHARMA: [
    { id: "xanax", label: "Xanax", source: "weekly", weeklyKey: "xantaken" },
    { id: "lsd", label: "LSD", source: "weekly", weeklyKey: "lsdtaken" },
    { id: "overdoses", label: "Overdoses", source: "weekly", weeklyKey: "overdosed" },
    { id: "alcohol", label: "Alcohol", source: "weekly", weeklyKey: "alcoholused" },
    { id: "boosters", label: "Boosters", source: "weekly", weeklyKey: "boostersused" },
    { id: "ecans", label: "Energy cans", source: "weekly", weeklyKey: "energydrinkused" },
    { id: "statEnhancers", label: "Stat enhancers", source: "weekly", weeklyKey: "statenhancersused" },
  ],
  "TRAVEL/CRIME/OTHER": [
    { id: "travelHours", label: "Hours travelled", source: "personal", aliases: ["traveltime", "traveltimehours", "travelhours", "hourswhiletraveling"], format: "hours" },
    { id: "bloodBags", label: "Blood bags", source: "personal", aliases: ["bloodbags", "bloodbagsused", "bloodbagssent"] },
    { id: "crimes", label: "Crimes", source: "personal", aliases: ["criminaloffences", "crimes", "totalcrimes"] },
    { id: "ocs", label: "Organized crimes", source: "personal", aliases: ["organisedcrimes", "organizedcrimes", "organisedcrimescompleted", "ocsuccess", "organisedcrimesuccess"] },
    { id: "busts", label: "Busts", source: "personal", aliases: ["busts", "membersbusted", "bustssuccessful"] },
    { id: "racesWon", label: "Races won", source: "personal", aliases: ["raceswon", "racewins", "racesvictories"] },
  ],
}

function factionReferenceNormalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function FactionReferenceRankings({ playerName, onNavigate, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [category, setCategory] = useState<FactionReferenceCategory>("CORE")
  const [weekly, setWeekly] = useState<FactionReferenceWeeklyPayload | null>(null)
  const [battle, setBattle] = useState<FactionReferenceBattlePayload | null>(null)
  const [rw, setRw] = useState<FactionReferenceWarPayload | null>(null)
  const [busy, setBusy] = useState(true)
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [error, setError] = useState("")
  const [battleError, setBattleError] = useState("")
  const [rwError, setRwError] = useState("")
  const [search, setSearch] = useState("")
  const [showDetailed, setShowDetailed] = useState(false)

  const load = async (forceRefresh = false) => {
    setBusy(true)
    setError("")
    setBattleError("")
    setRwError("")
    const headers = { Authorization: "Bearer " + sessionToken }
    const request = async <T,>(path: string): Promise<T> => {
      const response = await fetch(apiBase + path, { headers, cache: forceRefresh ? "no-store" : "default" })
      const result = await response.json() as { error?: string } & T
      if (!response.ok) throw new Error(result.error || "Could not load faction rankings.")
      return result
    }
    const results = await Promise.allSettled([
      request<FactionReferenceWeeklyPayload>("/api/faction/weekly-rankings"),
      request<FactionReferenceBattlePayload>("/api/faction/weekly-battle-stats"),
      request<FactionReferenceWarPayload>("/api/faction/rw-rankings" + (forceRefresh ? "?refresh=1" : "")),
    ])
    if (results[0].status === "fulfilled") setWeekly(results[0].value)
    else {
      setWeekly(null)
      setError(results[0].reason instanceof Error ? results[0].reason.message : "Weekly member statistics are unavailable.")
    }
    if (results[1].status === "fulfilled") setBattle(results[1].value)
    else {
      setBattle(null)
      setBattleError(results[1].reason instanceof Error ? results[1].reason.message : "TornStats battle-stat collection is not available yet.")
    }
    if (results[2].status === "fulfilled") setRw(results[2].value)
    else {
      setRw(null)
      setRwError(results[2].reason instanceof Error ? results[2].reason.message : "Ranked War history is not available.")
    }
    setBusy(false)
  }

  useEffect(() => { void load() }, [apiBase, sessionToken])

  const formatUtc = (value?: string | null) => value
    ? new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value)) + " UTC"
    : "—"
  const formatValue = (value: number | null, format: FactionReferenceMetric["format"]) => {
    if (value === null || !Number.isFinite(value)) return "—"
    if (format === "percent") return value.toFixed(2) + "%"
    if (format === "hours") return value.toFixed(1) + "h"
    if (format === "days") return value.toFixed(0) + "d"
    if (format === "money") return (value < 0 ? "−$" : "$") + Math.round(Math.abs(value)).toLocaleString()
    return Math.round(value).toLocaleString()
  }

  const weeklyMembers = weekly?.members ?? []
  const battleMembers = battle?.members ?? []
  const battleRanks = battle?.rankings
  const mergedMembers = new Map<string, {
    userId: string
    name: string
    position: string | null
    weekly?: FactionReferenceWeeklyMember
    battle?: FactionReferenceBattleMember
  }>()
  for (const member of weeklyMembers) mergedMembers.set(member.userId, {
    userId: member.userId, name: member.name || "Unknown member", position: member.position ?? null, weekly: member,
  })
  for (const member of battleMembers) {
    const current = mergedMembers.get(member.userId)
    mergedMembers.set(member.userId, {
      userId: member.userId,
      name: member.name || current?.name || "Unknown member",
      position: member.position ?? current?.position ?? null,
      weekly: current?.weekly,
      battle: member,
    })
  }
  const allMembers = Array.from(mergedMembers.values())
  const metricValue = (member: typeof allMembers[number], metric: FactionReferenceMetric): number | null => {
    if (metric.source === "battleTotal") return member.battle?.gained?.total ?? null
    if (metric.source === "battlePercent") return member.battle?.percentageGained ?? null
    if (metric.source === "weekly") {
      const value = metric.weeklyKey ? member.weekly?.metrics?.[metric.weeklyKey] : null
      if (typeof value === "number" && Number.isFinite(value)) return value
      return null
    }
    if (metric.source === "networthPercent") {
      const start = member.weekly?.startingNetworth
      const change = member.weekly?.metrics?.networth
      return typeof start === "number" && start > 0 && typeof change === "number" ? change / start * 100 : null
    }
    const wanted = new Set((metric.aliases ?? []).map(factionReferenceNormalize))
    const found = (member.battle?.personalStats ?? []).find(stat => wanted.has(factionReferenceNormalize(stat.label)))
    return found?.weeklyChange ?? null
  }

  const rankRows = (metric: FactionReferenceMetric) => {
    const measured = allMembers.map(member => ({ ...member, value: metricValue(member, metric) }))
    const known = measured.filter(row => row.value !== null)
      .sort((a, b) => Number(b.value) - Number(a.value) || a.name.localeCompare(b.name))
    const rankMap = new Map<string, number>()
    let previousValue: number | null = null
    let previousRank = 0
    known.forEach((row, index) => {
      const value = Number(row.value)
      const rank = previousValue === value ? previousRank : index + 1
      rankMap.set(row.userId, rank)
      previousValue = value
      previousRank = rank
    })
    const previousRanks = metric.source === "battleTotal"
      ? battleRanks?.totalGained
      : metric.source === "battlePercent" ? battleRanks?.percentageGained : null
    const previousMap = new Map((previousRanks ?? []).map(row => [row.userId, row.previousRank]))
    if (metric.source === "personal") {
      const previousValues = allMembers.map(member => {
        const wanted = new Set((metric.aliases ?? []).map(factionReferenceNormalize))
        const found = (member.battle?.personalStats ?? []).find(stat => wanted.has(factionReferenceNormalize(stat.label)))
        return { userId: member.userId, value: found?.previousWeeklyChange ?? null, name: member.name }
      }).filter(row => row.value !== null)
        .sort((a, b) => Number(b.value) - Number(a.value) || a.name.localeCompare(b.name))
      let previousValue: number | null = null
      let previousRank = 0
      previousValues.forEach((row, index) => {
        const value = Number(row.value)
        const rank = previousValue === value ? previousRank : index + 1
        previousMap.set(row.userId, rank)
        previousValue = value
        previousRank = rank
      })
    } else if (metric.source === "weekly" && metric.weeklyKey) {
      for (const member of allMembers) previousMap.set(member.userId, member.weekly?.previousRanks?.[metric.weeklyKey] ?? null)
    } else if (metric.source === "networthPercent") {
      for (const member of allMembers) previousMap.set(member.userId, member.weekly?.previousRanks?.networthPercent ?? null)
    }
    const filtered = measured.filter(row => !search.trim() ||
      row.name.toLowerCase().includes(search.trim().toLowerCase()) || row.userId.includes(search.trim()))
    return filtered.sort((a, b) => {
      const rankA = rankMap.get(a.userId), rankB = rankMap.get(b.userId)
      if (rankA === undefined && rankB === undefined) return a.name.localeCompare(b.name)
      if (rankA === undefined) return 1
      if (rankB === undefined) return -1
      return rankA - rankB
    }).map(row => ({
      ...row,
      rank: rankMap.get(row.userId) ?? null,
      previousRank: previousMap.get(row.userId) ?? null,
    }))
  }

  const currentRows = category === "RW" ? [] : factionReferenceCategories[category].map(metric => ({
    metric,
    rows: rankRows(metric),
    known: allMembers.filter(member => metricValue(member, metric) !== null).length,
  }))
  const periodLabel = weekly ? formatUtc(weekly.week.startAt) + " to " + formatUtc(weekly.week.endAt) : "This week"
  const coverage = battle?.summary?.completeBattleStatsMembers ?? 0
  const coverageTotal = battle?.summary?.memberCount ?? weekly?.totalMembers ?? 0

  if (showDetailed) return <div className="faction-reference-detailed"><button type="button" className="faction-reference-back" onClick={() => setShowDetailed(false)}>← Back to reference rankings</button><FactionWeeklyRankings {...{ playerName, onNavigate, apiBase, sessionToken }} /></div>

  return (
    <main className="module-page faction-module faction-reference-module">
      <section className="module-heading faction-reference-heading">
        <h1>Weekly rankings</h1>
        <p>Resets every Sunday at 7:10 PM EST.</p>
      </section>
      <section className="faction-reference-toolbar">
        <div className="faction-reference-period">
          <strong>{periodLabel}</strong>
          {!weekly && <span>Waiting for this week's data</span>}
        </div>
        <div className="faction-reference-actions">
          <button type="button" onClick={() => setShowDetailed(true)}>Detailed analysis</button>
          <button type="button" onClick={() => { setRefreshBusy(true); void load(true).finally(() => setRefreshBusy(false)) }} disabled={busy || refreshBusy}>{busy || refreshBusy ? "Refreshing…" : "Refresh"}</button>
        </div>
      </section>
      <section className="faction-reference-status">
        <span>Members<strong>{weekly?.totalMembers ?? battle?.summary?.memberCount ?? "—"}</strong></span>
        <span>Battle stats known<strong>{coverageTotal ? coverage + " / " + coverageTotal : "—"}</strong></span>
        <span>Stale spy sources<strong>{battle?.summary?.staleSpyMembers ?? "—"}</strong></span>
        <span>Stale personal data<strong>{battle?.summary?.stalePersonalStatsMembers ?? "—"}</strong></span>
        <span>Ranked wars<strong>{rw?.summary?.warCount ?? rw?.wars?.length ?? "—"}</strong></span>
        <span>Updated<strong>{weekly ? formatUtc(weekly.week.generatedAt) : "—"}</strong></span>
      </section>
      {error && <p className="faction-reference-error" role="alert">{error}</p>}
      <nav className="faction-reference-tabs" aria-label="Faction weekly ranking categories">
        {(["CORE", "COMBAT", "PHARMA", "TRAVEL/CRIME/OTHER", "RW"] as FactionReferenceCategory[]).map(item => (
          <button type="button" key={item} className={category === item ? "active" : ""} onClick={() => setCategory(item)}>{factionReferenceCategoryLabels[item]}</button>
        ))}
      </nav>
      {category === "RW" ? (
        <section className="faction-reference-rw">
          <div className="faction-reference-category-heading">
            <div><h2>Ranked war hits</h2><p>Hits per member across the last 20 wars.</p></div>
            <span>{rw?.summary?.status === "partial" ? "Partial history" : rw ? "History cached" : "Awaiting data"}</span>
          </div>
          {rwError && <p className="faction-reference-error" role="alert">{rwError}</p>}
          {rw?.cache?.warning && <p className="faction-reference-warning">{rw.cache.warning}</p>}
          {rw && rw.members.length ? (
            <div className="faction-reference-table-wrap faction-reference-rw-wrap">
              <table className="faction-reference-table faction-reference-rw-table">
                <thead><tr>
                  <th>Member ID</th><th>Name</th><th>Last 5</th><th>Last 10</th>
                  {rw.wars.map(war => <th key={war.warId} title={war.label}>{war.warId}</th>)}
                </tr></thead>
                <tbody>{rw.members.filter(member => !search.trim() || member.name.toLowerCase().includes(search.trim().toLowerCase()) || member.userId.includes(search.trim())).map(member => (
                  <tr key={member.userId}>
                    <td>{member.userId}</td>
                    <td><a href={"https://www.torn.com/profiles.php?XID=" + encodeURIComponent(member.userId)} target="_blank" rel="noreferrer">{member.name}</a></td>
                    <td className="faction-reference-number">{member.hitsLast5} <small>({member.hitsLast5KnownWars}/5)</small></td>
                    <td className="faction-reference-number">{member.hitsLast10} <small>({member.hitsLast10KnownWars}/10)</small></td>
                    {rw.wars.map(war => <td key={war.warId} className="faction-reference-number">{member.hitsByWar[war.warId] === null ? "—" : member.hitsByWar[war.warId]}</td>)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <div className="faction-reference-empty">{busy ? "Loading Ranked War history…" : "No Ranked War data has been collected yet."}</div>}
        </section>
      ) : (
        <section className="faction-reference-leaderboards">
          <div className="faction-reference-category-heading">
            <div><h2>{factionReferenceCategoryLabels[category]}</h2></div>
            <details className="fine-print"><summary>About these numbers</summary><p>Ranked by change since the weekly reset. Networth can shift with faction vault deposits or withdrawals. Stale or missing data is left unranked.</p></details>
          </div>
          {battleError && <p className="faction-reference-warning">TornStats is not ready: {battleError} Battle stats stay unavailable until the faction Donor Key is set in Organization → API Connections.</p>}
          <label className="faction-reference-search"><span className="visually-hidden">Search members</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search by name or Torn ID" /></label>
          {currentRows.map(({ metric, rows, known }, index) => (
            <details className="faction-reference-board" key={metric.id} open={index === 0}>
              <summary><strong>{metric.label}</strong><span className="faction-reference-board-coverage">{known} of {allMembers.length} known</span></summary>
              <div className="faction-reference-table-wrap">
                <table className="faction-reference-table">
                  <thead><tr><th>#</th><th>Last week</th><th>Member</th><th className="faction-reference-number">Change</th></tr></thead>
                  <tbody>{rows.map(row => (
                    <tr key={row.userId} className={row.userId === "0" ? "faction-reference-self" : ""}>
                      <td className="faction-reference-rank">{row.rank ?? "—"}</td>
                      <td>{row.previousRank ?? "—"}</td>
                      <td><a href={"https://www.torn.com/profiles.php?XID=" + encodeURIComponent(row.userId)} target="_blank" rel="noreferrer">{row.name}</a></td>
                      <td className="faction-reference-number">{formatValue(row.value, metric.format)}</td>
                    </tr>
                  ))}</tbody>
                </table>
                {!known && <p className="faction-reference-board-note">No data for this week yet.</p>}
              </div>
            </details>
          ))}
        </section>
      )}
      <footer className="module-footer"><span>{busy ? "Collecting…" : "Read-only report"}</span></footer>
    </main>
  )
}

export function FactionWorkspacePlaceholder(props: FactionWorkspaceProps) {
  const [tab, setTab] = useState<"weekly" | "live" | "activity" | "stats" | "directory">("weekly")
  return (
    <div className="faction-workspace-switcher">
      <WorkspaceHeader brandSubtitle="FACTION WORKSPACE" onNavigate={props.onNavigate} />
      <WorkspaceTabs
        ariaLabel="Faction dashboard sections"
        className="faction-workspace-tabs"
        items={[
          { key: "weekly", label: "Weekly rankings" },
          { key: "live", label: "Live member status" },
          { key: "activity", label: "Faction activity" },
          { key: "stats", label: "Faction totals" },
          { key: "directory", label: "Company directory" },
        ]}
        activeKey={tab}
        onChange={key => setTab(key as typeof tab)}
      />
      {tab === "weekly" ? <FactionReferenceRankings {...props} /> : tab === "live" ? <FactionLiveStatus {...props} /> : tab === "activity" ? <FactionActivityFeed {...props} /> : tab === "stats" ? <FactionStatsOverview {...props} /> : <FactionCompanyDirectory {...props} />}
    </div>
  )
}

const factionStatsLabels: Record<string, string> = {
  "medicalitemsused": "Medical items used",
  "criminaloffences": "Criminal offences",
  "organisedcrimerespect": "Organised crime respect",
  "organisedcrimemoney": "Organised crime money",
  "organisedcrimesuccess": "Organised crimes succeeded",
  "organisedcrimefail": "Organised crimes failed",
  "attackswon": "Attacks won",
  "attackslost": "Attacks lost",
  "attacksleave": "Attacks left",
  "attacksmug": "Attacks mugged",
  "attackshosp": "Attacks hospitalized",
  "bestchain": "Best chain",
  "busts": "Busts",
  "revives": "Revives",
  "jails": "Times jailed",
  "hosps": "Times hospitalized",
  "medicalitemrecovery": "Medical item recovery",
  "medicalcooldownused": "Medical cooldown used",
  "candyused": "Candy used",
  "alcoholused": "Alcohol consumed",
  "energydrinkused": "Energy drinks used",
  "drugsused": "Drugs used",
  "drugoverdoses": "Drug overdoses",
  "rehabs": "Rehabs",
  "caymaninterest": "Cayman interest",
  "traveltimes": "Travel trips",
  "traveltime": "Time spent travelling",
  "hunting": "Hunting",
  "attacksdamagehits": "Attack damage hits",
  "attacksdamage": "Attack damage",
  "hosptimegiven": "Hospital time given",
  "hosptimereceived": "Hospital time received",
  "attacksdamaging": "Damaging attacks",
  "attacksrunaway": "Attacks escaped",
  "highestterritories": "Highest territories held",
  "territoryrespect": "Territory respect"
}
const factionStatsGroups = [
  {
    "title": "Combat & territory",
    "names": [
      "attackswon",
      "attackslost",
      "attacksleave",
      "attacksmug",
      "attackshosp",
      "bestchain",
      "attacksdamagehits",
      "attacksdamage",
      "attacksdamaging",
      "attacksrunaway",
      "highestterritories",
      "territoryrespect"
    ]
  },
  {
    "title": "Crime & medical",
    "names": [
      "criminaloffences",
      "organisedcrimerespect",
      "organisedcrimemoney",
      "organisedcrimesuccess",
      "organisedcrimefail",
      "busts",
      "jails",
      "hosps",
      "revives",
      "medicalitemsused",
      "medicalitemrecovery",
      "medicalcooldownused",
      "rehabs",
      "drugoverdoses"
    ]
  },
  {
    "title": "Training & consumables",
    "names": [
      "candyused",
      "alcoholused",
      "energydrinkused",
      "drugsused"
    ]
  },
  {
    "title": "Travel & other",
    "names": [
      "caymaninterest",
      "traveltimes",
      "traveltime",
      "hunting",
      "hosptimegiven",
      "hosptimereceived"
    ]
  }
]

function FactionStatsOverview({ onNavigate, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [payload, setPayload] = useState<FactionStatsPayload | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState("")

  const load = async () => {
    setBusy(true)
    setError("")
    try {
      const response = await fetch(apiBase + "/api/faction/stats", {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const result = await response.json() as { error?: string } & Partial<FactionStatsPayload>
      if (!response.ok) throw new Error(result.error || "Could not load faction-wide totals.")
      if (!Array.isArray(result.stats) || !Array.isArray(result.missingStatNames) || !Array.isArray(result.unexpectedStatNames)) {
        throw new Error("The faction stats response is incomplete.")
      }
      setPayload(result as FactionStatsPayload)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load faction-wide totals.")
      setPayload(null)
    } finally { setBusy(false) }
  }

  useEffect(() => { void load() }, [apiBase, sessionToken])

  const values = new Map((payload?.stats ?? []).map(stat => [stat.name, stat.value]))
  // Older snapshots treated membersamount as a missing field; it is not a Torn /faction/stats counter.
  const missingStatNames = (payload?.missingStatNames ?? []).filter(name => name !== "membersamount")
  const number = (value: number | undefined) => value === undefined
    ? "—"
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)
  const capturedAt = payload?.snapshot?.capturedAt
    ? new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }).format(new Date(payload.snapshot.capturedAt)) + " UTC"
    : "Awaiting first successful capture"

  return (
    <main className="module-page faction-module faction-stats-module">
      <header className="module-topbar"><a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); onNavigate("/") }}><span className="portal-brand-mark">NF</span><span><strong>Naughty Family</strong></span></a><button type="button" onClick={() => onNavigate("/")}>← Return to portal</button></header>
      <section className="module-heading"><h1>Lifetime totals</h1><p>Faction-wide counters from Torn.</p></section>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <section className="faction-stats-toolbar">
        <div><small>FACTION STATS SNAPSHOT</small><strong className="faction-stats-captured-at">{capturedAt}</strong><span>{payload?.snapshot ? payload.snapshot.returnedStatCount + " recognized counters captured" : "No saved snapshot yet"}{missingStatNames.length ? " · " + missingStatNames.length + " fields not returned" : ""}</span></div>
        <button type="button" onClick={() => void load()} disabled={busy}>{busy ? "Refreshing…" : "Refresh ↻"}</button>
      </section>
      {busy && !payload ? <p className="historical-key-muted">Loading the latest faction-wide totals…</p> : payload?.snapshot ? (
        <>
          {factionStatsGroups.map(group => (
            <section className="halloween-panel faction-stats-group" key={group.title}>
              <div className="faction-directory-heading"><div><div className="halloween-status"><i /> FACTION AGGREGATES</div><h2>{group.title}</h2><p>Latest successful capture. A dash means Torn did not return that field.</p></div></div>
              <div className="faction-stats-grid">
                {group.names.map(name => <article key={name}><small>{factionStatsLabels[name] || name}</small><strong>{number(values.get(name))}</strong></article>)}
              </div>
            </section>
          ))}
          {(missingStatNames.length > 0 || payload.unexpectedStatNames.length > 0) && (
            <section className="historical-empty faction-stats-schema-note">
              <strong>API field coverage</strong>
              <span>{missingStatNames.length ? "Not included in this capture: " + missingStatNames.join(", ") + ". " : ""}{payload.unexpectedStatNames.length ? "New, unrecognized Torn fields: " + payload.unexpectedStatNames.join(", ") + "." : ""}</span>
            </section>
          )}
        </>
      ) : (
        <section className="historical-empty"><strong>No faction totals have been captured yet.</strong><span>The scheduled faction collector saves a timestamped snapshot every 15 minutes. Totals will appear after its first successful run.</span></section>
      )}
      <footer className="module-footer"><span>{payload?.generatedAt ? "Read " + new Date(payload.generatedAt).toLocaleTimeString() : "Collection status unavailable"}</span></footer>
    </main>
  )
}

function FactionWeeklyRankings({ playerName, onNavigate, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [payload, setPayload] = useState<FactionWeeklyPayload | null>(null)
  const [metric, setMetric] = useState<FactionWeeklyRankingMetric>("xantaken")
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState("")
  const [historyWeeks, setHistoryWeeks] = useState<FactionWeeklyHistoryOption[]>([])
  const [historyWeekStart, setHistoryWeekStart] = useState("")
  const [compareWeekStart, setCompareWeekStart] = useState("")
  const [historyPayload, setHistoryPayload] = useState<FactionWeeklyHistoryPayload | null>(null)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState("")
  const historyRequestSequence = useRef(0)
  const [statusFilter, setStatusFilter] = useState<WeeklyLeaderboardStatusFilter>("all")
  const [participationFilter, setParticipationFilter] = useState<WeeklyLeaderboardParticipationFilter>("all")
  const [anomaliesOnly, setAnomaliesOnly] = useState(false)
  const [sortBy, setSortBy] = useState<WeeklyLeaderboardSortKey>("rank")
  const [sortDirection, setSortDirection] = useState<WeeklyLeaderboardDirection>("asc")
  const [showUnrankedRows, setShowUnrankedRows] = useState(false)
  const [selectedMember, setSelectedMember] = useState<{
    member: FactionWeeklyMember | FactionWeeklyHistoryMember
    weekStartAt: string
    weekEndAt: string
    archived: boolean
  } | null>(null)

  const load = async () => {
    setBusy(true)
    setError("")
    try {
      const response = await fetch(apiBase + "/api/faction/weekly-rankings?metric=" + encodeURIComponent(metric), {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const result = await response.json() as { error?: string } & Partial<FactionWeeklyPayload>
      if (!response.ok) throw new Error(result.error || "Could not load faction weekly rankings.")
      if (!result.week || !Array.isArray(result.members) || !result.summary) throw new Error("The weekly ranking response is incomplete.")
      setPayload(result as FactionWeeklyPayload)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load faction weekly rankings.")
      setPayload(null)
    } finally { setBusy(false) }
  }

  const loadHistoryWeeks = async () => {
    try {
      const response = await fetch(apiBase + "/api/faction/weekly-history", {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const result = await response.json() as { error?: string; reports?: FactionWeeklyHistoryOption[] }
      if (!response.ok || !Array.isArray(result.reports)) throw new Error(result.error || "Could not load completed weekly reports.")
      setHistoryWeeks(result.reports)
      setHistoryWeekStart(current => current || result.reports?.[0]?.weekStartAt || "")
      setCompareWeekStart(current => current || result.reports?.[1]?.weekStartAt || "")
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : "Could not load completed weekly reports.")
    }
  }

  const loadHistoryComparison = useCallback(async () => {
    if (!historyWeekStart) {
      setHistoryPayload(null)
      setHistoryBusy(false)
      return
    }
    const requestId = ++historyRequestSequence.current
    setHistoryBusy(true)
    setHistoryError("")
    setHistoryPayload(null)
    try {
      const query = new URLSearchParams({ weekStart: historyWeekStart, metric })
      if (compareWeekStart && compareWeekStart < historyWeekStart) query.set("compareTo", compareWeekStart)
      const response = await fetch(apiBase + "/api/faction/weekly-history?" + query.toString(), {
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const result = await response.json() as { error?: string } & Partial<FactionWeeklyHistoryPayload>
      if (!response.ok || !result.report || !Array.isArray(result.members)) {
        throw new Error(result.error || "Could not load that completed weekly report.")
      }
      if (requestId !== historyRequestSequence.current) return
      setHistoryPayload(result as FactionWeeklyHistoryPayload)
    } catch (caught) {
      if (requestId !== historyRequestSequence.current) return
      setHistoryError(caught instanceof Error ? caught.message : "Could not load completed weekly comparison.")
      setHistoryPayload(null)
    } finally {
      if (requestId === historyRequestSequence.current) setHistoryBusy(false)
    }
  }, [apiBase, compareWeekStart, historyWeekStart, metric, sessionToken])

  useEffect(() => { void load() }, [apiBase, sessionToken, metric])
  useEffect(() => { void loadHistoryWeeks() }, [apiBase, sessionToken])
  useEffect(() => {
    if (!historyWeekStart) return
    void loadHistoryComparison()
    return () => { historyRequestSequence.current += 1 }
  }, [historyWeekStart, loadHistoryComparison])

  const filtered = filterAndSortWeeklyMembers(payload?.members || [], {
    search,
    status: statusFilter,
    participation: participationFilter,
    anomaliesOnly,
    sortBy,
    direction: sortDirection,
    selectedMetric: metric,
  })
  const selectedMetricKnownMembers = !payload ? 0 : metric === "gymEnergy"
    ? payload.summary.gymEnergy.knownMembers
    : metric === "battleStatsGained"
      ? payload.summary.battleStatsGained.knownMembers
      : metric === "battleStatsChangePercent"
        ? payload.summary.battleStatsChangePercent.knownMembers
        : payload.summary[metric].knownMembers
  const noKnownSelectedMetricData = Boolean(payload?.members.length && selectedMetricKnownMembers === 0)
  const sortedHistoryMembers = useMemo(() => (historyPayload?.members ?? []).slice().sort((left: FactionWeeklyHistoryMember, right: FactionWeeklyHistoryMember) => {
    if (left.rank === null && right.rank === null) return left.name.localeCompare(right.name)
    if (left.rank === null) return 1
    if (right.rank === null) return -1
    return left.rank - right.rank || left.name.localeCompare(right.name)
  }), [historyPayload])
  const formatNumber = (value: number | null, selected: FactionWeeklyRankingMetric = metric) => {
    if (value === null || !Number.isFinite(value)) return "—"
    if (selected === "networth") return (value < 0 ? "−$" : "$") + Math.round(Math.abs(value)).toLocaleString()
    if (selected === "battleStatsChangePercent") return value.toFixed(2) + "%"
    return Math.round(value).toLocaleString()
  }
  const formatUtc = (value: string) => new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(value)) + " UTC"
  const formatEst = (value: string) => new Intl.DateTimeFormat("en-US", {
    timeZone: "Etc/GMT+5", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(value)) + " EST"
  const remaining = (seconds: number) => {
    const days = Math.floor(seconds / 86400)
    const hours = Math.floor((seconds % 86400) / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return days ? days + "d " + hours + "h remaining" : hours + "h " + minutes + "m remaining"
  }
  const statusLabel = (value: FactionWeeklyMember["status"]) => ({
    complete: "Complete", partial: "Partial data", incomplete: "Incomplete",
    waiting_for_baseline: "Waiting for weekly baseline", waiting_for_update: "Waiting for next sample", anomaly: "Counter anomaly",
  })[value]
  const metricValue = (member: FactionWeeklyMember, key: FactionWeeklyRankingMetric): number | null => {
    if (key === "gymEnergy") return member.gymEnergy
    if (key === "battleStatsGained" || key === "battleStatsChangePercent") return member.battleStats[key]
    return member.metrics[key]
  }
  const metricTotal = (key: FactionWeeklyMetric) => {
    const aggregate = payload?.summary[key]
    return !aggregate || aggregate.knownMembers === 0 ? "—" : formatNumber(aggregate.total, key)
  }
  const gymKnownMembers = payload?.summary.gymEnergy.knownMembers ?? 0
  const gymEnergyTotal = gymKnownMembers
    ? formatNumber(payload?.summary.gymEnergy.total ?? 0, "drugsused")
    : "—"
  const timingLabel = (capturedAt: string | null | undefined, deviation: number | null | undefined, late: boolean | null | undefined) => {
    if (!capturedAt) return "Awaiting first sample"
    if (deviation === null || deviation === undefined) return formatUtc(capturedAt)
    const minutes = Math.max(0, Math.ceil(deviation / 60))
    return formatUtc(capturedAt) + (late ? " · late by " + minutes + "m" : " · within 5m")
  }
  const metricsStatus = payload?.boundary.statsStatus || "not_scheduled"
  const gymStatus = payload?.boundary.gymEnergyStatus || "not_scheduled"
  const setSort = (key: WeeklyLeaderboardSortKey) => {
    if (sortBy === key) setSortDirection(current => current === "asc" ? "desc" : "asc")
    else {
      setSortBy(key)
      setSortDirection(key === "rank" || key === "name" || key === "position" ? "asc" : "desc")
    }
  }
  const sortHeader = (label: string, key: WeeklyLeaderboardSortKey) => (
    <th aria-sort={sortBy === key ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="faction-weekly-sort-button" onClick={() => setSort(key)} aria-label={"Sort by " + label}>
        {label}<span aria-hidden="true">{sortBy === key ? (sortDirection === "asc" ? " ↑" : " ↓") : " ↕"}</span>
      </button>
    </th>
  )

  return (
    <main className="module-page faction-module faction-weekly-module">
      <header className="module-topbar"><a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); onNavigate("/") }}><span className="portal-brand-mark">NF</span><span><strong>Naughty Family</strong></span></a><button type="button" onClick={() => onNavigate("/")}>← Return to portal</button></header>
      <section className="module-heading"><h1>Weekly rankings</h1><p>Progress since Sunday 7:10 PM EST.</p></section>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <section className="faction-weekly-toolbar">
        <div><small>REPORTING WINDOW · FIXED EST</small><strong>{payload ? formatEst(payload.week.startAt) + " – " + formatEst(payload.week.endAt) : "Sunday 7:10 PM EST – following Sunday 7:10 PM EST"}</strong><span>{payload ? remaining(payload.week.secondsRemaining) : "Weekly 168-hour reporting window"}</span></div>
        <div className="faction-weekly-controls">
          <label>Rank by<select value={metric} onChange={event => { setMetric(event.target.value as FactionWeeklyRankingMetric); setShowUnrankedRows(false) }}>{factionWeeklyMetricOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <button type="button" onClick={() => void load()} disabled={busy}>{busy ? "Loading…" : "Refresh ↻"}</button>
        </div>
      </section>
      {payload?.week.transition && <p className="field-hint">One-time schedule transition: the existing November 22 baseline is retained through Sunday, November 29 at 7:10 PM EST. The recurring Sunday 7:10 PM EST window begins at that next boundary.</p>}
      <section className="faction-weekly-boundary-status">
        <span>Sunday stats baseline: <strong>{metricsStatus.replace(/_/g, " ")}</strong></span>
        <span>First stats capture: <strong>{timingLabel(payload?.boundary.statsCapturedAt, payload?.boundary.statsTimingDeviationSeconds, payload?.boundary.statsLate)}</strong></span>
        <span>Gym-energy baseline: <strong>{gymStatus.replace(/_/g, " ")}</strong></span>
        <span>First gym capture: <strong>{timingLabel(payload?.boundary.gymEnergyCapturedAt, payload?.boundary.gymEnergyTimingDeviationSeconds, payload?.boundary.gymEnergyLate)}</strong></span>
        <span>TornStats: <strong>{payload?.tornStatsCollection.status.replace(/_/g, " ") || "not loaded"}</strong></span>
        <span>Latest TornStats capture: <strong>{payload?.tornStatsCollection.lastCapturedAt ? formatUtc(payload.tornStatsCollection.lastCapturedAt) : "Awaiting snapshot"}</strong></span>
        <span>Fresh battle-stat samples: <strong>{payload?.tornStatsCollection.freshBattleStatsMemberCount ?? "—"} / {payload?.tornStatsCollection.memberCount ?? "—"}</strong></span>
        <span>Updated: <strong>{payload ? formatUtc(payload.generatedAt) : "—"}</strong></span>
      </section>
      <section className="faction-weekly-summary">
        <article><small>FACTION MEMBERS</small><strong>{payload?.totalMembers ?? "—"}</strong><span>Current membership intervals</span></article>
        <article><small>COMPLETE WEEKLY DATA</small><strong>{payload?.completeMembers ?? "—"}</strong><span>All 18 public counters available</span></article>
        <article><small>KNOWN XANAX THIS WEEK</small><strong>{metricTotal("xantaken")}</strong><span>{payload?.summary.xantaken.knownMembers ?? 0} members with known deltas</span></article>
        <article><small>KNOWN LSD THIS WEEK</small><strong>{metricTotal("lsdtaken")}</strong><span>{payload?.summary.lsdtaken.knownMembers ?? 0} members with known deltas</span></article>
        <article><small>KNOWN ALCOHOL THIS WEEK</small><strong>{metricTotal("alcoholused")}</strong><span>{payload?.summary.alcoholused.knownMembers ?? 0} members with known deltas</span></article>
        <article><small>KNOWN BOOSTERS THIS WEEK</small><strong>{metricTotal("boostersused")}</strong><span>{payload?.summary.boostersused.knownMembers ?? 0} members with known deltas</span></article>
        <article><small>KNOWN ENERGY DRINKS THIS WEEK</small><strong>{metricTotal("energydrinkused")}</strong><span>{payload?.summary.energydrinkused.knownMembers ?? 0} members with known deltas</span></article>
        <article><small>KNOWN GYM ENERGY THIS WEEK</small><strong>{gymEnergyTotal}</strong><span>{gymKnownMembers} members with known deltas</span></article>
        <article><small>BATTLE STATS GAINED</small><strong>{formatNumber(payload?.summary.battleStatsGained.total ?? null, "battleStatsGained")}</strong><span>{payload?.summary.battleStatsGained.knownMembers ?? 0} members with fresh weekly samples</span></article>
        <article><small>AVERAGE BATTLE STAT CHANGE</small><strong>{formatNumber(payload?.summary.battleStatsChangePercent.average ?? null, "battleStatsChangePercent")}</strong><span>{payload?.summary.battleStatsChangePercent.knownMembers ?? 0} members with a non-zero baseline</span></article>
      </section>
      <section className="halloween-panel faction-weekly-ranking-panel">
        <div className="faction-directory-heading"><div><div className="halloween-status"><i /> LIVE WEEKLY LEADERBOARD</div><h2>{factionWeeklyMetricOptions.find(option => option.value === metric)?.label || "Weekly activity"}</h2><p>Sorted by weekly change, not lifetime totals. Members without a valid baseline or ending sample remain unranked.</p></div><input aria-label="Search faction members" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search member or Torn ID…" /></div>
        <div className="faction-weekly-filter-controls">
          <label>Data status<select value={statusFilter} onChange={event => setStatusFilter(event.target.value as WeeklyLeaderboardStatusFilter)}>
            <option value="all">All data states</option><option value="complete">Complete</option><option value="partial">Partial</option><option value="incomplete">Incomplete</option><option value="waiting_for_baseline">Waiting for baseline</option><option value="waiting_for_update">Waiting for update</option><option value="anomaly">Counter anomaly</option>
          </select></label>
          <label>Participation<select value={participationFilter} onChange={event => setParticipationFilter(event.target.value as WeeklyLeaderboardParticipationFilter)}>
            <option value="all">All participation</option><option value="full_week">Full week</option><option value="partial_week">Partial week</option><option value="unknown">Unknown</option>
          </select></label>
          <label className="faction-weekly-anomaly-toggle"><input type="checkbox" checked={anomaliesOnly} onChange={event => setAnomaliesOnly(event.target.checked)} /><span>Only members with counter anomalies</span></label>
          <ActionButton onClick={() => { setSearch(""); setStatusFilter("all"); setParticipationFilter("all"); setAnomaliesOnly(false) }}>Clear filters</ActionButton>
          <span className="faction-weekly-result-count">{filtered.length} of {payload?.members.length ?? 0} members</span>
        </div>
        <p className="faction-weekly-filter-help">Data status describes snapshot completeness; participation describes how much of the reporting week is represented; counter anomalies flag values that decreased between samples. Search and filters combine, so a member must match every selected condition. Clear filters restores the full list.</p>
        {busy && !payload ? <p className="historical-key-muted">Loading weekly snapshots…</p> : noKnownSelectedMetricData && filtered.length && !showUnrankedRows ? (
          <div className="historical-empty faction-weekly-no-metric-data" role="status">
            <strong>No current-week values for this metric yet.</strong>
            <span>0 of {payload?.members.length ?? 0} members have a known {factionWeeklyMetricOptions.find(option => option.value === metric)?.label || "selected metric"} value. Unknown values are not zero and cannot be ranked yet.</span>
            <button type="button" className="secondary-button" onClick={() => setShowUnrankedRows(true)}>Show member data states</button>
          </div>
        ) : filtered.length ? (
          <DataTableFrame className="historical-leaderboard" ariaLabel="Weekly faction rankings">
            {noKnownSelectedMetricData && showUnrankedRows && <div className="faction-weekly-no-metric-data"><strong>All selected metric values are currently unknown.</strong><span>These rows expose each member's collection status and baseline coverage; the dashes are not zero-valued results.</span><button type="button" className="secondary-button" onClick={() => setShowUnrankedRows(false)}>Hide member data states</button></div>}
            <table><thead><tr>{sortHeader("RANK", "rank")}{sortHeader("MEMBER", "name")}{sortHeader("POSITION", "position")}{sortHeader("SELECTED METRIC", "selectedMetric")}{sortHeader("XANAX", "xantaken")}{sortHeader("LSD", "lsdtaken")}{sortHeader("ALCOHOL", "alcoholused")}{sortHeader("BOOSTERS", "boostersused")}{sortHeader("ENERGY DRINKS", "energydrinkused")}{sortHeader("REFILLS", "refills")}{sortHeader("GYM ENERGY", "gymEnergy")}{sortHeader("BATTLE STATS GAINED", "battleStatsGained")}{sortHeader("% BATTLE STAT CHANGE", "battleStatsChangePercent")}{sortHeader("STARTING NETWORTH", "startingNetworth")}{sortHeader("CURRENT NETWORTH", "endingNetworth")}{sortHeader("NETWORTH CHANGE", "networth")}{sortHeader("DATA", "completeness")}</tr></thead><tbody>
              {filtered.map(member => <tr key={member.userId}>
                <td>{member.rank === null ? "—" : "#" + member.rank}</td>
                <td><button type="button" className="faction-weekly-member-link" onClick={() => setSelectedMember({ member, weekStartAt: payload?.week.startAt || "", weekEndAt: payload?.week.endAt || "", archived: false })} aria-expanded={selectedMember?.member.userId === member.userId}>{member.name}</button><small>#{member.userId}</small></td>
                <td>{member.position || "—"}</td>
                <td><strong>{formatNumber(metricValue(member, metric), metric)}</strong></td>
                <td>{formatNumber(member.metrics.xantaken)}</td>
                <td>{formatNumber(member.metrics.lsdtaken)}</td>
                <td>{formatNumber(member.metrics.alcoholused)}</td>
                <td>{formatNumber(member.metrics.boostersused)}</td>
                <td>{formatNumber(member.metrics.energydrinkused)}</td>
                <td>{formatNumber(member.metrics.refills)}</td>
                <td>{formatNumber(member.gymEnergy, "drugsused")}</td>
                <td>{formatNumber(member.battleStats.battleStatsGained, "battleStatsGained")}</td>
                <td>{formatNumber(member.battleStats.battleStatsChangePercent, "battleStatsChangePercent")}</td>
                <td>{formatNumber(member.startingNetworth, "networth")}</td>
                <td>{formatNumber(member.endingNetworth, "networth")}</td>
                <td>{formatNumber(member.metrics.networth, "networth")}</td>
                <td>
                  <span className={"coverage-pill " + (member.status === "complete" ? "complete" : member.status === "anomaly" || member.status === "incomplete" ? "partial" : "collecting")}>{statusLabel(member.status)}</span>
                  <small>{member.participation.replace(/_/g, " ")}</small>
                  <small>{member.baselineCapturedAt ? "Base " + formatUtc(member.baselineCapturedAt) : "No baseline sample"}</small>
                  <small>{member.endingCapturedAt ? "End " + formatUtc(member.endingCapturedAt) : "No ending sample"}</small>
                  {member.anomalyMetrics.length > 0 && <small className="faction-weekly-anomaly">Decreased: {member.anomalyMetrics.join(", ")}</small>}
                </td>
              </tr>)}
            </tbody></table>
          </DataTableFrame>
        ) : <EmptyState className="historical-empty" title={payload?.members.length ? "No members match these filters." : "Weekly baseline is being prepared."} description={payload?.members.length ? "Adjust your search or one or more filters, or clear filters to see the full list." : "The weekly rankings need a Sunday baseline and a later sample before members can be ranked. Values remain unknown until both samples are available."} />}
      </section>
      {selectedMember && (() => {
        const member = selectedMember.member
        const archivedComparison = "comparison" in member ? member.comparison : null
        return (
          <section className="faction-weekly-member-detail" aria-label={"Weekly profile for " + member.name}>
            <div className="faction-weekly-member-detail-heading">
              <div><small>{selectedMember.archived ? "ARCHIVED WEEKLY PROFILE" : "CURRENT WEEKLY PROFILE"}</small><h3>{member.name}</h3><span>#{member.userId} · {member.position || "Position unavailable"} · Level {member.level ?? "—"}</span></div>
              <button type="button" onClick={() => setSelectedMember(null)}>Close profile ×</button>
            </div>
            <div className="faction-weekly-member-meta">
              <article><small>REPORTING WINDOW</small><strong>{formatEst(selectedMember.weekStartAt)} – {formatEst(selectedMember.weekEndAt)}</strong></article>
              <article><small>DATA STATUS</small><strong>{statusLabel(member.status)}</strong></article>
              <article><small>PARTICIPATION</small><strong>{member.participation.replace(/_/g, " ")}</strong></article>
              <article><small>KNOWN COUNTERS</small><strong>{member.knownMetricCount} / 18</strong></article>
              <article><small>BATTLE STAT DATA</small><strong>{member.battleStats.battleStatsStatus.replace(/_/g, " ")}</strong></article>
              <article><small>STARTING BATTLE STATS</small><strong>{formatNumber(member.battleStats.startingBattleStatsTotal, "battleStatsGained")}</strong></article>
              <article><small>ENDING BATTLE STATS</small><strong>{formatNumber(member.battleStats.endingBattleStatsTotal, "battleStatsGained")}</strong></article>
              <article><small>STARTING NETWORTH</small><strong>{formatNumber(member.startingNetworth, "networth")}</strong></article>
              <article><small>ENDING NETWORTH</small><strong>{formatNumber(member.endingNetworth, "networth")}</strong></article>
            </div>
            <div className="faction-weekly-member-capture">
              <span>Stats baseline: <strong>{member.baselineCapturedAt ? formatUtc(member.baselineCapturedAt) : "Unavailable"}</strong></span>
              <span>Stats ending sample: <strong>{member.endingCapturedAt ? formatUtc(member.endingCapturedAt) : "Unavailable"}</strong></span>
              <span>Gym baseline: <strong>{member.gymEnergyBaselineCapturedAt ? formatUtc(member.gymEnergyBaselineCapturedAt) : "Unavailable"}</strong></span>
              <span>Gym ending sample: <strong>{member.gymEnergyEndingCapturedAt ? formatUtc(member.gymEnergyEndingCapturedAt) : "Unavailable"}</strong></span>
              <span>Battle-stat baseline source: <strong>{member.battleStats.battleStatsBaselineTimestamp ? formatUtc(new Date(member.battleStats.battleStatsBaselineTimestamp * 1000).toISOString()) : "Unavailable"}</strong></span>
              <span>Battle-stat ending source: <strong>{member.battleStats.battleStatsEndingTimestamp ? formatUtc(new Date(member.battleStats.battleStatsEndingTimestamp * 1000).toISOString()) : "Unavailable"}</strong></span>
              <span>Battle-stat freshness: <strong>{member.battleStats.battleStatsFreshness}</strong></span>
              <span>Ending source: <strong>{member.endingIsBoundary ? "Sunday boundary capture" : "Latest in-week capture"}</strong></span>
            </div>
            <div className="historical-leaderboard faction-weekly-snapshot-history">
              <table>
                <thead><tr><th>METRIC</th><th>WEEK START BASELINE</th><th>LATEST LIFETIME VALUE</th><th>WEEKLY DELTA</th><th>METRIC COVERAGE &amp; FRESHNESS</th></tr></thead>
                <tbody>{factionWeeklyMetricOptions.map(option => {
                  const isBattleMetric = option.value === "battleStatsGained" || option.value === "battleStatsChangePercent"
                  const startingValue = isBattleMetric
                    ? member.battleStats.startingBattleStatsTotal
                    : option.value === "gymEnergy" ? member.startingGymEnergy : member.startingMetrics[option.value as FactionWeeklyMetric]
                  const endingValue = isBattleMetric
                    ? member.battleStats.endingBattleStatsTotal
                    : option.value === "gymEnergy" ? member.endingGymEnergy : member.endingMetrics[option.value as FactionWeeklyMetric]
                  const baselineAt = isBattleMetric
                    ? member.battleStats.battleStatsBaselineCapturedAt
                    : option.value === "gymEnergy" ? member.gymEnergyBaselineCapturedAt : member.baselineCapturedAt
                  const endingAt = isBattleMetric
                    ? member.battleStats.battleStatsEndingCapturedAt
                    : option.value === "gymEnergy" ? member.gymEnergyEndingCapturedAt : member.endingCapturedAt
                  let coverage = isBattleMetric ? member.battleStats.battleStatsStatus.replace(/_/g, " ") : "Known at both samples"
                  if (!baselineAt) coverage = "Baseline unavailable"
                  else if (!endingAt) coverage = "Ending sample unavailable"
                  else if (startingValue === null) coverage = "Missing at baseline"
                  else if (endingValue === null) coverage = "Missing at ending"
                  else if (!isBattleMetric && member.anomalyMetrics.includes(option.value)) coverage = "Counter decreased"
                  return <tr key={option.value}>
                    <td>{option.label}</td>
                    <td>{formatNumber(startingValue, isBattleMetric ? "battleStatsGained" : option.value)}</td>
                    <td>{formatNumber(endingValue, isBattleMetric ? "battleStatsGained" : option.value)}</td>
                    <td><strong>{formatNumber(metricValue(member, option.value), option.value)}</strong></td>
                    <td><span>{coverage}</span><small>Baseline: {baselineAt ? formatUtc(baselineAt) : "Unavailable"}</small><small>Ending: {endingAt ? formatUtc(endingAt) : "Unavailable"}</small></td>
                  </tr>
                })}</tbody>
              </table>
            </div>
            {member.anomalyMetrics.length > 0 && <p className="faction-weekly-profile-anomaly">Counter decreases flagged: {member.anomalyMetrics.join(", ")}. These values are excluded from positive-use rankings.</p>}
            {member.battleStats.battleStatsAnomaly && <p className="faction-weekly-profile-anomaly">Battle-stat total decreased between snapshots. The value is withheld from positive-gain rankings pending review.</p>}
            <div className="faction-weekly-member-metrics">
              {factionWeeklyMetricOptions.map(option => <article key={option.value}><small>{option.label} · WEEKLY</small><strong>{formatNumber(metricValue(member, option.value), option.value)}</strong></article>)}
            </div>
            {archivedComparison && <div className="faction-weekly-profile-comparison"><span>Previous period value: <strong>{formatNumber(archivedComparison.previousValue)}</strong></span><span>Week-over-week change: <strong>{formatNumber(archivedComparison.weeklyChange)}</strong></span><span>Previous rank: <strong>{archivedComparison.previousRank === null ? "—" : "#" + archivedComparison.previousRank}</strong></span><span>Rank movement: <strong>{archivedComparison.rankMovement === null ? "—" : archivedComparison.rankMovement > 0 ? "↑ " + archivedComparison.rankMovement : archivedComparison.rankMovement < 0 ? "↓ " + Math.abs(archivedComparison.rankMovement) : "No change"}</strong></span></div>}
            <p className="faction-weekly-profile-note">These are weekly changes derived from public faction snapshots, not lifetime counter totals. Missing data remains unavailable rather than zero. No private bars or cooldown data is included.</p>
          </section>
        )
      })()}
      <section className="halloween-panel faction-weekly-history-panel">
        <div className="faction-directory-heading">
          <div>
            <div className="halloween-status"><i /> ARCHIVED WEEKLY REPORTS</div>
            <h2>History &amp; week-to-week comparison</h2>
            <p>Completed reports are immutable snapshots. Compare a member's weekly activity and ranking against an earlier Sunday 7:10 PM EST-to-EST period.</p>
          </div>
        </div>
        {historyError && <p className="settings-feedback error" role="alert">{historyError}</p>}
        {historyWeeks.length ? (
          <>
            <div className="faction-weekly-history-controls">
              <label>Completed week
                <select value={historyWeekStart} onChange={event => {
                  const selected = event.target.value
                  setHistoryWeekStart(selected)
                  if (compareWeekStart && compareWeekStart >= selected) {
                    setCompareWeekStart(historyWeeks.find(report => report.weekStartAt < selected)?.weekStartAt || "")
                  }
                }}>
                  {historyWeeks.map(report => <option key={report.weekStartAt} value={report.weekStartAt}>{formatEst(report.weekStartAt)} · {report.status}</option>)}
                </select>
              </label>
              <label>Compare against
                <select value={compareWeekStart} onChange={event => setCompareWeekStart(event.target.value)}>
                  <option value="">No comparison</option>
                  {historyWeeks.filter(report => report.weekStartAt < historyWeekStart).map(report =>
                    <option key={report.weekStartAt} value={report.weekStartAt}>{formatEst(report.weekStartAt)} · {report.status}</option>
                  )}
                </select>
              </label>
              <span className="field-hint" role="status" aria-live="polite">{historyBusy ? "Updating report and week-to-week comparison…" : "Report and comparison update automatically."}</span>
            </div>
            {historyBusy && !historyPayload ? <div className="historical-empty"><strong>Loading the selected weekly report…</strong><span>Current members will appear in rank order once the report is ready.</span></div> : historyPayload ? (
              <>
                <div className="faction-weekly-history-meta">
                  <span>REPORT STATUS <strong>{historyPayload.report.status}</strong></span>
                  <span>MEMBERS <strong>{historyPayload.report.completeMemberCount}/{historyPayload.report.memberCount} complete</strong></span>
                  <span>FINALIZED <strong>{formatUtc(historyPayload.report.finalizedAt)}</strong></span>
                  {historyPayload.comparedReport && <span>COMPARISON <strong>{formatUtc(historyPayload.comparedReport.weekStartAt)}</strong></span>}
                </div>
                <p className="field-hint">Showing all {sortedHistoryMembers.length.toLocaleString()} report members in ascending rank order. Unranked members appear after ranked members; no member limit is applied.</p>
                <div className="historical-leaderboard">
                  <table>
                    <thead><tr><th>RANK</th><th>MEMBER</th><th>WEEKLY VALUE</th><th>PREVIOUS WEEK</th><th>WEEK CHANGE</th><th>PREVIOUS RANK</th><th>RANK MOVEMENT</th><th>DATA</th></tr></thead>
                    <tbody>
                      {sortedHistoryMembers.map(member => {
                        const value = metricValue(member, metric)
                        const movement = member.comparison.rankMovement
                        return <tr key={member.userId}>
                          <td>{member.rank === null ? "—" : "#" + member.rank}</td>
                          <td><button type="button" className="faction-weekly-member-link" onClick={() => setSelectedMember({ member, weekStartAt: historyPayload.report.weekStartAt, weekEndAt: historyPayload.report.weekEndAt, archived: true })} aria-expanded={selectedMember?.member.userId === member.userId}>{member.name}</button><small>#{member.userId}</small></td>
                          <td>{formatNumber(value, metric)}</td>
                          <td>{formatNumber(member.comparison.previousValue, metric)}</td>
                          <td>{formatNumber(member.comparison.weeklyChange, metric)}</td>
                          <td>{member.comparison.previousRank === null ? "—" : "#" + member.comparison.previousRank}</td>
                          <td>{movement === null ? "—" : movement > 0 ? "↑ " + movement : movement < 0 ? "↓ " + Math.abs(movement) : "—"}</td>
                          <td><span className={"coverage-pill " + (member.status === "complete" ? "complete" : member.status === "anomaly" || member.status === "incomplete" ? "partial" : "collecting")}>{statusLabel(member.status)}</span><small>{member.participation.replace(/_/g, " ")}</small></td>
                        </tr>
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ) : <div className="historical-empty"><strong>No report loaded yet.</strong><span>Choose a completed week and optionally an earlier week, then load the comparison.</span></div>}
          </>
        ) : <div className="historical-empty"><strong>No completed weekly reports yet.</strong><span>The first archived report is created after the following Sunday boundary collections finish. The current week remains provisional until then.</span></div>}
      </section>
      <footer className="module-footer"><span>Signed in as {playerName} · Public faction-key snapshots only</span></footer>
    </main>
  )
}

type FactionLiveMember = {
  userId: string
  name: string
  position: string | null
  level: number | null
  daysInFaction: number | null
  rosterCapturedAt: string
  lastActionStatus: string | null
  lastActionTimestamp: number | null
  lastActionRelative: string | null
  statusDescription: string | null
  statusDetails: string | null
  statusState: string | null
  statusUntil: string | null
  statusColor: string | null
  isRevivable: boolean | null
  reviveSetting: string | null
  isOnWall: boolean | null
  isInOc: boolean | null
  hasEarlyDischarge: boolean | null
  privateLive: {
    capturedAt: string
    bars: Record<"energy" | "nerve" | "happy" | "life", { current: number | null; maximum: number | null }>
    cooldowns: { drug: number | null; booster: number | null; medical: number | null }
    networth: Record<string, number> | null
    sourceTimestamps: { capturedAt?: string; networthSourceTimestamp?: number | null } | null
  } | null
}

type FactionLivePayload = {
  generatedAt: string
  roster: { runId: string; capturedAt: string; scheduledAt: string; memberCount: number } | null
  collection: Array<{ collectionKind: string; lastSuccessAt: string | null; lastError: string | null }>
  liveStatus: {
    freshness: "fresh" | "stale" | "unavailable"
    capturedAt: string | null
    ageSeconds: number | null
    lastAttemptAt: string | null
    lastError: string | null
    memberCount: number
    refreshIntervalSeconds: number
  }
  members: FactionLiveMember[]
}

type FactionLiveFilter = "all" | "online" | "idle" | "offline" | "inactive24" | "inactive72" | "hospital" | "wall" | "oc" | "revivable" | "reviveEveryone" | "reviveFriendsFaction" | "reviveNoOne" | "reviveUnknown" | "unknown"

function formatPrivateLiveBar(value: { current: number | null; maximum: number | null } | undefined): string {
  if (!value || value.current === null && value.maximum === null) return "Unknown"
  return (value.current === null ? "—" : Math.round(value.current).toLocaleString()) +
    " / " + (value.maximum === null ? "—" : Math.round(value.maximum).toLocaleString())
}

function formatPrivateLiveSourceTime(timestampSeconds: number | null | undefined): string {
  if (timestampSeconds === null || timestampSeconds === undefined || !Number.isFinite(timestampSeconds)) return "Source time unavailable"
  const date = new Date(timestampSeconds * 1000)
  if (!Number.isFinite(date.getTime())) return "Source time unavailable"
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date) + " UTC"
}

function formatPrivateLiveCooldown(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "Unknown"
  if (seconds <= 0) return "Ready"
  const total = Math.ceil(seconds)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days) return days + "d " + hours + "h"
  if (hours) return hours + "h " + minutes + "m"
  if (minutes) return minutes + "m"
  return total + "s"
}

function liveLastActionMs(member: FactionLiveMember): number | null {
  return typeof member.lastActionTimestamp === "number" && Number.isFinite(member.lastActionTimestamp)
    ? member.lastActionTimestamp * 1000
    : null
}

function liveActivityState(member: FactionLiveMember): "online" | "idle" | "offline" | "unknown" {
  const value = (member.lastActionStatus || "").trim().toLowerCase()
  if (value.includes("online")) return "online"
  if (value.includes("idle")) return "idle"
  if (value.includes("offline")) return "offline"
  return "unknown"
}

function liveIsHospitalized(member: FactionLiveMember): boolean {
  return [member.statusDescription, member.statusDetails, member.statusState]
    .some(value => String(value || "").toLowerCase().includes("hospital"))
}

function liveDurationLabel(timestampMs: number | null, nowMs: number): string {
  if (timestampMs === null) return "Unknown"
  const seconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (seconds < 60) return "Under a minute"
  if (seconds < 3600) return Math.floor(seconds / 60) + "m"
  const hours = Math.floor(seconds / 3600)
  if (hours < 48) return hours + "h"
  const days = Math.floor(hours / 24)
  return days + "d " + hours % 24 + "h"
}

function liveRelativeTime(timestampMs: number | null, nowMs: number): string {
  if (timestampMs === null) return "No last-action timestamp"
  const seconds = Math.round((timestampMs - nowMs) / 1000)
  const absolute = Math.abs(seconds)
  const [value, unit] = absolute < 3600
    ? [Math.round(seconds / 60), "minute"]
    : absolute < 86400
      ? [Math.round(seconds / 3600), "hour"]
      : [Math.round(seconds / 86400), "day"]
  const relativeValue = typeof value === "number" ? value : Number(value)
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(relativeValue, unit as Intl.RelativeTimeFormatUnit)
}

function liveStatusUntil(value: string | null, nowMs: number): string | null {
  if (!value) return null
  const raw = value.trim()
  if (!raw) return null
  const numeric = /^\d+$/.test(raw) ? Number(raw) : null
  const timestamp = numeric === null ? Date.parse(raw) : numeric < 100000000000 ? numeric * 1000 : numeric
  if (!Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  if (timestamp <= nowMs) return "Timer elapsed"
  return "Until " + new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date) + " UTC"
}

function FactionLiveStatus({ playerName, onNavigate, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [payload, setPayload] = useState<FactionLivePayload | null>(null)
  const [filter, setFilter] = useState<FactionLiveFilter>("all")
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState("")
  const loadInFlight = useRef(false)

  const load = async (showBusy = true) => {
    if (loadInFlight.current) return
    loadInFlight.current = true
    if (showBusy) setBusy(true)
    setError("")
    try {
      const response = await fetch(apiBase + "/api/faction/performance?liveStatus=1", {
        cache: "no-store",
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const result = await response.json() as { error?: string } & Partial<FactionLivePayload>
      if (!response.ok) throw new Error(result.error || "Could not load the latest faction roster.")
      if (!Array.isArray(result.members)) throw new Error("The latest faction roster is not available yet.")
      setPayload(result as FactionLivePayload)
    } catch (caught) {
      // Keep the last successful capture visible; its age/freshness label remains authoritative.
      setError(caught instanceof Error ? caught.message : "Could not refresh live member status.")
    } finally {
      loadInFlight.current = false
      if (showBusy) setBusy(false)
    }
  }

  useEffect(() => {
    void load()
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false)
    }, 60_000)
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(false)
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      window.clearInterval(refreshTimer)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [apiBase, sessionToken])

  const nowMs = Date.now()
  const allMembers = payload?.members || []
  const countInactive = (thresholdHours: number, upperHours?: number) => allMembers.filter(member => {
    const lastAction = liveLastActionMs(member)
    if (lastAction === null) return false
    const hours = Math.max(0, (nowMs - lastAction) / 3600000)
    return hours >= thresholdHours && (upperHours === undefined || hours < upperHours)
  }).length
  const onlineCount = allMembers.filter(member => liveActivityState(member) === "online").length
  const idleCount = allMembers.filter(member => liveActivityState(member) === "idle").length
  const offlineCount = allMembers.filter(member => liveActivityState(member) === "offline").length
  const unknownCount = allMembers.filter(member => liveActivityState(member) === "unknown").length
  const hospitalCount = allMembers.filter(liveIsHospitalized).length
  const wallCount = allMembers.filter(member => member.isOnWall === true).length
  const ocCount = allMembers.filter(member => member.isInOc === true).length
  const revivableCount = allMembers.filter(member => member.isRevivable === true).length

  const matchesFilter = (member: FactionLiveMember): boolean => {
    const state = liveActivityState(member)
    const actionMs = liveLastActionMs(member)
    const hours = actionMs === null ? null : Math.max(0, (nowMs - actionMs) / 3600000)
    switch (filter) {
      case "online": return state === "online"
      case "idle": return state === "idle"
      case "offline": return state === "offline"
      case "inactive24": return hours !== null && hours >= 24
      case "inactive72": return hours !== null && hours >= 72
      case "hospital": return liveIsHospitalized(member)
      case "wall": return member.isOnWall === true
      case "oc": return member.isInOc === true
      case "revivable": return member.isRevivable === true
      case "reviveEveryone": return member.reviveSetting === "Everyone"
      case "reviveFriendsFaction": return member.reviveSetting === "Friends & faction"
      case "reviveNoOne": return member.reviveSetting === "No one"
      case "reviveUnknown": return !member.reviveSetting || member.reviveSetting === "Unknown"
      case "unknown": return state === "unknown" || actionMs === null
      default: return true
    }
  }
  const filtered = allMembers.filter(member => {
    const term = search.trim().toLowerCase()
    const searchMatch = !term || [member.name, member.userId, member.position].some(value => String(value ?? "").toLowerCase().includes(term))
    return searchMatch && matchesFilter(member)
  }).sort((a, b) => {
    const aTime = liveLastActionMs(a)
    const bTime = liveLastActionMs(b)
    if (aTime === null && bTime === null) return (a.name || "").localeCompare(b.name || "")
    if (aTime === null) return 1
    if (bTime === null) return -1
    return aTime - bTime
  })

  const formatRosterCapture = (value: string) => new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(value)) + " UTC"
  const liveStatus = payload?.liveStatus
  const liveStatusAgeMinutes = liveStatus?.ageSeconds === null || liveStatus?.ageSeconds === undefined
    ? null
    : Math.floor(liveStatus.ageSeconds / 60)
  const liveStatusCapturedAt = liveStatus?.capturedAt ?? null
  const liveStatusFreshness = liveStatus?.freshness ?? "unavailable"
  const liveStatusStale = liveStatusFreshness !== "fresh"
  const statusCollection = payload?.collection.find(item => item.collectionKind === "roster")

  return (
    <main className="module-page faction-module faction-live-module">
      <header className="module-topbar"><a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); onNavigate("/") }}><span className="portal-brand-mark">NF</span><span><strong>Naughty Family</strong></span></a><button type="button" onClick={() => onNavigate("/")}>← Return to portal</button></header>
      <section className="module-heading"><h1>Member status</h1><p>Who is online, in hospital, or available to revive.</p></section>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <section className={"faction-live-freshness " + (liveStatusStale ? "stale" : "")}>
        <span>Live status: <strong>{liveStatusFreshness === "fresh" ? "Current" : liveStatusFreshness === "stale" ? "Stale" : "Unavailable"}</strong></span>
        <span>Last live update: <strong>{liveStatusCapturedAt ? formatRosterCapture(liveStatusCapturedAt) : "—"}</strong></span>
        <span>Age: <strong>{liveStatusAgeMinutes === null ? "—" : liveStatusAgeMinutes + " min"}</strong></span>
        <span>Refresh cadence: <strong>Every 5 minutes while this view is open</strong></span>
        <span>History capture: <strong>{statusCollection?.lastSuccessAt ? formatRosterCapture(statusCollection.lastSuccessAt) : "not available"}</strong></span>
        <button type="button" onClick={() => void load()} disabled={busy}>{busy ? "Refreshing…" : "Refresh ↻"}</button>
      </section>
      {liveStatusStale && <p className="faction-live-warning" role="status">{liveStatusFreshness === "unavailable" ? "A live Torn status capture is not available yet." : "The last successful live status capture is older than 10 minutes."} {liveStatus?.lastError ? "Last refresh: " + liveStatus.lastError : "The last saved roster remains visible; automatic refresh will retry while this view is open."}</p>}
      {liveStatus?.lastError && !liveStatusStale && <p className="faction-live-warning" role="status">The latest refresh attempt failed, but the last successful capture is still within the freshness window: {liveStatus.lastError}</p>}
      <section className="faction-live-summary">
        <article><small>ROSTER MEMBERS</small><strong>{liveStatus?.memberCount ?? payload?.roster?.memberCount ?? "—"}</strong><span>Latest available public roster</span></article>
        <article><small>ONLINE</small><strong>{payload ? onlineCount : "—"}</strong><span>Latest Torn action status</span></article>
        <article><small>IDLE</small><strong>{payload ? idleCount : "—"}</strong><span>Latest Torn action status</span></article>
        <article><small>INACTIVE 24H+</small><strong>{payload ? countInactive(24) : "—"}</strong><span>Based on Unix last-action time</span></article>
        <article><small>INACTIVE 72H+</small><strong>{payload ? countInactive(72) : "—"}</strong><span>Based on Unix last-action time</span></article>
        <article><small>HOSPITAL</small><strong>{payload ? hospitalCount : "—"}</strong><span>Current public status snapshot</span></article>
        <article><small>ON WALL</small><strong>{payload ? wallCount : "—"}</strong><span>Public faction roster flag</span></article>
        <article><small>IN OC</small><strong>{payload ? ocCount : "—"}</strong><span>Public faction roster flag</span></article>
        <article><small>KEY REVIVABLE</small><strong>{payload ? revivableCount : "—"}</strong><span>{payload ? unknownCount + " unknown · " + offlineCount + " offline" : "Owner-specific API field"}</span></article>
      </section>
      <section className="halloween-panel faction-live-panel">
        <div className="faction-directory-heading">
          <div><div className="halloween-status"><i /> LATEST PUBLIC FACTION ROSTER</div><h2>Member activity</h2><p>Sorted by oldest known last action first, with unknown timestamps kept at the bottom. A missing timestamp is not treated as inactivity.</p></div>
          <div className="faction-live-search"><input aria-label="Search faction members" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search member, position, or Torn ID…" /><select aria-label="Filter live member status" value={filter} onChange={event => setFilter(event.target.value as FactionLiveFilter)}><option value="all">All members</option><option value="online">Online</option><option value="idle">Idle</option><option value="offline">Offline</option><option value="inactive24">Inactive 24h+</option><option value="inactive72">Inactive 72h+</option><option value="hospital">Hospital</option><option value="wall">On wall</option><option value="oc">In OC</option><option value="revivable">Key revivable (owner-specific)</option><option value="reviveEveryone">Revive setting: Everyone</option><option value="reviveFriendsFaction">Revive setting: Friends &amp; faction</option><option value="reviveNoOne">Revive setting: No one</option><option value="reviveUnknown">Revive setting: Unknown</option><option value="unknown">Unknown activity</option></select></div>
        </div>
        {busy && !payload ? <p className="historical-key-muted">Loading the latest roster snapshot…</p> : filtered.length ? (
          <DataTableFrame className="historical-leaderboard faction-live-table-wrap" ariaLabel="Faction live member status table">
            <table><thead><tr><th>MEMBER</th><th>ACTIVITY</th><th>LAST ACTION</th><th>INACTIVITY</th><th>STATUS / TIMER</th><th>REVIVE SETTING</th><th>KEY REVIVABLE</th><th>FLAGS</th><th>VOLUNTARY LIVE DATA</th></tr></thead><tbody>
              {filtered.map(member => {
                const actionMs = liveLastActionMs(member)
                const hospitalized = liveIsHospitalized(member)
                const state = liveActivityState(member)
                const timer = liveStatusUntil(member.statusUntil, nowMs)
                return <tr key={member.userId} className={hospitalized ? "faction-live-hospital-row" : ""}>
                  <td><strong>{member.name}</strong><small>#{member.userId} · {member.position || "No position"} · Lv {member.level ?? "—"}</small></td>
                  <td><span className={"faction-live-pill " + state}>{state === "unknown" ? "Unknown" : state}</span></td>
                  <td>{liveRelativeTime(actionMs, nowMs)}<small>{actionMs === null ? "Timestamp unavailable" : new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(actionMs)) + " UTC"}</small></td>
                  <td>{liveDurationLabel(actionMs, nowMs)}</td>
                  <td><strong>{member.statusDescription || member.statusState || "Unknown"}</strong>{member.statusDetails && <small>{member.statusDetails}</small>}{hospitalized && timer && <small>{timer}</small>}</td>
                  <td>{member.reviveSetting || "Unknown"}</td>
                  <td><span className={"faction-live-pill " + (member.isRevivable === true ? "yes" : member.isRevivable === false ? "no" : "unknown")}>{member.isRevivable === true ? "Yes" : member.isRevivable === false ? "No" : "Unknown"}</span></td>
                  <td className="faction-live-flags">{member.isOnWall === true && <span>Wall</span>}{member.isInOc === true && <span>OC</span>}{member.hasEarlyDischarge === true && <span>Early discharge</span>}{member.isOnWall !== true && member.isInOc !== true && member.hasEarlyDischarge !== true ? "—" : ""}</td>
                  <td className="faction-live-private-data">{member.privateLive ? <>
                    <small>Updated {liveDurationLabel(Date.parse(member.privateLive.capturedAt), nowMs)} ago</small>
                    <div className="faction-live-private-bars">
                      <span>Energy <strong>{formatPrivateLiveBar(member.privateLive.bars?.energy)}</strong></span>
                      <span>Nerve <strong>{formatPrivateLiveBar(member.privateLive.bars?.nerve)}</strong></span>
                      <span>Happy <strong>{formatPrivateLiveBar(member.privateLive.bars?.happy)}</strong></span>
                      <span>Life <strong>{formatPrivateLiveBar(member.privateLive.bars?.life)}</strong></span>
                    </div>
                    <div className="faction-live-private-cooldowns">
                      <span>Drug <strong>{formatPrivateLiveCooldown(member.privateLive.cooldowns?.drug)}</strong></span>
                      <span>Booster <strong>{formatPrivateLiveCooldown(member.privateLive.cooldowns?.booster)}</strong></span>
                      <span>Medical <strong>{formatPrivateLiveCooldown(member.privateLive.cooldowns?.medical)}</strong></span>
                    </div>
                    {member.privateLive.networth && <small>Detailed networth: <strong>{member.privateLive.networth.total === undefined ? "—" : "$" + Math.round(member.privateLive.networth.total).toLocaleString()}</strong> · {formatPrivateLiveSourceTime(member.privateLive.sourceTimestamps?.networthSourceTimestamp)}</small>}
                  </> : <span className="faction-live-private-unavailable">Not connected or not shared</span>}</td>
                </tr>
              })}
            </tbody></table>
          </DataTableFrame>
        ) : <EmptyState className="historical-empty" title={allMembers.length ? "No members match that filter." : "No completed faction roster is available."} description={allMembers.length ? "Change the activity filter or search term." : "The scheduled roster collector will populate this view when its first full run succeeds."} />}
      </section>
      <footer className="module-footer"><span>Signed in as {playerName} · Public faction roster fields only</span></footer>
    </main>
  )
}

type FactionActivityEvent = {
  id: string
  eventType: "member_added" | "member_removed" | "activity_changed" | "status_changed" | "wall_changed" | "oc_changed" | "early_discharge_changed" | "revive_setting_changed" | "position_changed"
  occurredAt: string
  userId: string
  memberName: string
  detail: string
  previousValue: string | null
  currentValue: string | null
}

type FactionInactivityBand = "normal" | "inactive_24h" | "inactive_72h" | "unknown"
type FactionInactivityMember = {
  userId: string
  name: string
  position: string | null
  level: number | null
  lastActionStatus: string | null
  lastActionAt: string | null
  elapsedSeconds: number | null
  classification: FactionInactivityBand
  statusDescription: string | null
  statusDetails: string | null
  statusState: string | null
  statusUntil: string | null
  reviveSetting: string | null
  isOnWall: boolean | null
  isInOc: boolean | null
  hasEarlyDischarge: boolean | null
}
type FactionActivityMemberProfile = FactionInactivityMember & {
  rosterCapturedAt: string
  estimatedJoinedAt: string | null
  firstSeenAt: string | null
  leftObservedAt: string | null
  observedChangeCount: number
  lastObservedChangeAt: string | null
  memberEventsTruncated: boolean
}
type FactionInactivityTrendPoint = {
  capturedAt: string
  lastActionAt: string | null
  lastActionStatus: string | null
  elapsedSeconds: number | null
  classification: FactionInactivityBand
}

type FactionActivityPayload = {
  generatedAt: string
  comparisonStatus: "compared" | "waiting_for_roster" | "waiting_for_previous_roster"
  latestRoster: { runId: string; capturedAt: string; scheduledAt: string; memberCount: number } | null
  previousRoster: { runId: string; capturedAt: string; scheduledAt: string; memberCount: number } | null
  historyRangeDays: 7 | 30 | 90
  samplingIntervalHours: number
  sampledSnapshotCount: number
  oldestSampledAt: string | null
  historyTruncated: boolean
  eventCount: number
  totalObservedEventCount: number
  eventsTruncated: boolean
  eventCounts: Record<string, number>
  events: FactionActivityEvent[]
  inactivityCounts: Record<FactionInactivityBand, number>
  inactivityMembers: FactionInactivityMember[]
  memberProfile: FactionActivityMemberProfile | null
  memberEvents: FactionActivityEvent[]
  memberEventsTruncated: boolean
  memberTrend: {
    memberId: string | null
    memberName: string | null
    sampleCount: number
    knownSampleCount: number
    points: FactionInactivityTrendPoint[]
  }
}

type FactionActivityFilter = "all" | "membership" | "status" | "flags" | "settings" | "position"

const factionActivityLabels: Record<FactionActivityEvent["eventType"], string> = {
  member_added: "Member added",
  member_removed: "Member removed",
  activity_changed: "Activity status",
  status_changed: "Member status",
  wall_changed: "Wall status",
  oc_changed: "OC status",
  early_discharge_changed: "Early discharge",
  revive_setting_changed: "Revive setting",
  position_changed: "Position changed",
}

function factionActivityCategory(type: FactionActivityEvent["eventType"]): Exclude<FactionActivityFilter, "all"> {
  if (type === "member_added" || type === "member_removed") return "membership"
  if (type === "activity_changed" || type === "status_changed") return "status"
  if (type === "wall_changed" || type === "oc_changed" || type === "early_discharge_changed") return "flags"
  if (type === "revive_setting_changed") return "settings"
  return "position"
}

function factionInactivityLabel(classification: FactionInactivityBand): string {
  if (classification === "inactive_72h") return "72H+ inactive"
  if (classification === "inactive_24h") return "24H+ inactive"
  if (classification === "normal") return "Normal"
  return "Unknown"
}

function factionElapsedDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "Unknown"
  const safe = Math.max(0, Math.floor(seconds))
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  if (days > 0) return days + "d " + hours + "h"
  if (hours > 0) return hours + "h " + minutes + "m"
  return minutes + "m"
}

function FactionActivityFeed({ playerName, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [payload, setPayload] = useState<FactionActivityPayload | null>(null)
  const [filter, setFilter] = useState<FactionActivityFilter>("all")
  const [search, setSearch] = useState("")
  const [rangeDays, setRangeDays] = useState<7 | 30 | 90>(30)
  const [selectedMemberId, setSelectedMemberId] = useState("")
  const [visibleEventCount, setVisibleEventCount] = useState(50)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState("")
  const activityRequestSequence = useRef(0)

  const load = async (signal?: AbortSignal) => {
    const requestId = ++activityRequestSequence.current
    const requestedRangeDays = rangeDays
    setBusy(true)
    setError("")
    try {
      const query = "?days=" + requestedRangeDays + (selectedMemberId ? "&memberId=" + encodeURIComponent(selectedMemberId) : "")
      const response = await fetch(apiBase + "/api/faction/activity" + query, {
        cache: "no-store",
        headers: { Authorization: "Bearer " + sessionToken },
        signal,
      })
      const result = await response.json() as { error?: string } & Partial<FactionActivityPayload>
      if (signal?.aborted || requestId !== activityRequestSequence.current) return
      if (!response.ok) throw new Error(result.error || "Could not load faction activity.")
      if (!Array.isArray(result.events) || !result.comparisonStatus || !result.memberTrend || !Array.isArray(result.inactivityMembers)) {
        throw new Error("The faction activity response is incomplete.")
      }
      const expectedSamplingIntervalHours = requestedRangeDays === 7 ? 1 : requestedRangeDays === 30 ? 4 : 24
      if (result.historyRangeDays !== requestedRangeDays || result.samplingIntervalHours !== expectedSamplingIntervalHours) {
        throw new Error("Faction Activity returned history with a different range or sample spacing than selected. Refresh to try again.")
      }
      setPayload(result as FactionActivityPayload)
    } catch (caught) {
      if (signal?.aborted || requestId !== activityRequestSequence.current) return
      setError(caught instanceof Error ? caught.message : "Could not load faction activity.")
      setPayload(null)
    } finally {
      if (!signal?.aborted && requestId === activityRequestSequence.current) setBusy(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [apiBase, sessionToken, rangeDays, selectedMemberId])
  useEffect(() => { setVisibleEventCount(50) }, [filter, search, rangeDays])

  const currentFallenIds = new Set([
    ...(payload?.inactivityMembers ?? [])
      .filter(member => isFallenFactionStatus(member.statusDescription))
      .map(member => member.userId),
    ...(payload?.memberProfile && isFallenFactionStatus(payload.memberProfile.statusDescription)
      ? [payload.memberProfile.userId]
      : []),
  ])
  const visibleInactivityMembers = (payload?.inactivityMembers ?? []).filter(member => !currentFallenIds.has(member.userId))
  const visibleMemberProfile = payload?.memberProfile &&
    !currentFallenIds.has(payload.memberProfile.userId) &&
    !isFallenFactionStatus(payload.memberProfile.statusDescription)
    ? payload.memberProfile
    : null
  const visibleEvents = (payload?.events ?? []).filter(event => !currentFallenIds.has(event.userId))
  const visibleMemberEvents = (payload?.memberEvents ?? []).filter(event => !currentFallenIds.has(event.userId))
  const visibleTrendAvailable = Boolean(payload?.memberTrend.memberId && !currentFallenIds.has(payload.memberTrend.memberId))
  useEffect(() => {
    if (payload && selectedMemberId && !visibleInactivityMembers.some(member => member.userId === selectedMemberId)) {
      setSelectedMemberId("")
    }
  }, [payload, selectedMemberId])

  const formatAt = (value: string) => {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return "Unknown time"
    return new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(date) + " UTC"
  }
  const events = visibleEvents.filter(event => {
    const term = search.trim().toLowerCase()
    const matchesSearch = !term || [event.memberName, event.userId, event.detail, event.previousValue, event.currentValue]
      .some(value => String(value ?? "").toLowerCase().includes(term))
    return matchesSearch && (filter === "all" || factionActivityCategory(event.eventType) === filter)
  })
  const comparisonLabel = payload?.comparisonStatus === "compared"
    ? "Sampled completed rosters compared"
    : payload?.comparisonStatus === "waiting_for_previous_roster"
      ? "Waiting for a second completed roster"
      : "Waiting for the first completed roster"
  const typeCount = (type: FactionActivityEvent["eventType"]) => visibleEvents.filter(event => event.eventType === type).length
  const activeMemberId = selectedMemberId || (visibleTrendAvailable ? payload?.memberTrend.memberId : "") || ""
  const selectedMember = visibleInactivityMembers.find(member => member.userId === activeMemberId) ?? null
  const trendPoints = visibleTrendAvailable ? payload?.memberTrend.points ?? [] : []
  const visibleInactivityCounts = {
    normal: visibleInactivityMembers.filter(member => member.classification === "normal").length,
    inactive_24h: visibleInactivityMembers.filter(member => member.classification === "inactive_24h").length,
    inactive_72h: visibleInactivityMembers.filter(member => member.classification === "inactive_72h").length,
    unknown: visibleInactivityMembers.filter(member => member.classification === "unknown").length,
  }
  const trendMaximum = Math.max(1, ...trendPoints.map(point => point.elapsedSeconds ?? 0))

  return (
    <main className="module-page faction-module faction-activity-module">
      <section className="module-heading"><h1>Activity</h1><p>Roster changes and inactivity over time.</p></section>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <section className="faction-activity-freshness">
        <div><small>LATEST COMPLETED ROSTER</small><strong>{payload?.latestRoster ? formatAt(payload.latestRoster.capturedAt) : "—"}</strong></div>
        <div><small>OLDEST SAMPLED ROSTER</small><strong>{payload?.oldestSampledAt ? formatAt(payload.oldestSampledAt) : "—"}</strong></div>
        <div><small>COMPARISON</small><strong>{comparisonLabel}</strong></div>
        <div><small>OBSERVED CHANGES</small><strong>{payload?.eventCount ?? "—"}{payload?.eventsTruncated ? "+" : ""}</strong></div>
        <button type="button" onClick={() => void load()} disabled={busy}>{busy ? "Refreshing…" : "Refresh ↻"}</button>
      </section>
      <section className="faction-activity-summary">
        <article><small>MEMBERS ADDED</small><strong>{typeCount("member_added")}</strong></article>
        <article><small>DEPARTURES OBSERVED</small><strong>{typeCount("member_removed")}</strong></article>
        <article><small>ACTIVITY / STATUS CHANGES</small><strong>{typeCount("activity_changed") + typeCount("status_changed")}</strong></article>
        <article><small>WALL / OC CHANGES</small><strong>{typeCount("wall_changed") + typeCount("oc_changed")}</strong></article>
        <article><small>REVIVE-SETTING CHANGES</small><strong>{typeCount("revive_setting_changed")}</strong></article>
      </section>
      <section className="faction-inactivity-workspace">
        <div className="faction-inactivity-heading">
          <div><div className="halloween-status"><i /> PUBLIC LAST-ACTION HISTORY</div><h2>Member inactivity trends</h2><p>Current roster counts and the selected member's recorded last-action age at each sampled snapshot.</p></div>
          <div className="faction-inactivity-controls">
            <label>History range<select aria-label="Activity history range" value={rangeDays} onChange={event => { const nextRangeDays = Number(event.target.value) as 7 | 30 | 90; if (nextRangeDays !== rangeDays) { activityRequestSequence.current += 1; setPayload(null); setRangeDays(nextRangeDays) } }}><option value={7}>7 days · hourly</option><option value={30}>30 days · every 4h</option><option value={90}>90 days · daily</option></select></label>
            <label>Member trend<select aria-label="Select member inactivity trend" value={selectedMemberId || (visibleTrendAvailable ? payload?.memberTrend.memberId : "") || ""} onChange={event => { const nextMemberId = event.target.value; if (nextMemberId !== selectedMemberId) { activityRequestSequence.current += 1; setPayload(null); setSelectedMemberId(nextMemberId) } }}><option value="" disabled>{visibleInactivityMembers.length ? "Select member" : "No eligible members"}</option>{visibleInactivityMembers.map(member => <option key={member.userId} value={member.userId}>{member.name} · #{member.userId}</option>)}</select></label>
          </div>
        </div>
        <div className="faction-inactivity-summary">
          <article className="normal"><small>NORMAL</small><strong>{payload ? visibleInactivityCounts.normal : "—"}</strong></article>
          <article className="inactive_24h"><small>24H+ INACTIVE</small><strong>{payload ? visibleInactivityCounts.inactive_24h : "—"}</strong></article>
          <article className="inactive_72h"><small>72H+ INACTIVE</small><strong>{payload ? visibleInactivityCounts.inactive_72h : "—"}</strong></article>
          <article className="unknown"><small>UNKNOWN</small><strong>{payload ? visibleInactivityCounts.unknown : "—"}</strong></article>
        </div>
        <div className="faction-inactivity-trend">
          <div className="faction-inactivity-trend-heading"><div><small>SELECTED MEMBER</small><strong>{selectedMember?.name || (visibleTrendAvailable ? payload?.memberTrend.memberName : null) || "No member available"}</strong><span>{selectedMember ? "#" + selectedMember.userId + " · " + factionInactivityLabel(selectedMember.classification) + " · " + factionElapsedDuration(selectedMember.elapsedSeconds) + " since last action" : "Waiting for public last-action samples"}</span></div><div><small>KNOWN SAMPLES</small><strong>{payload && visibleTrendAvailable ? payload.memberTrend.knownSampleCount + " / " + payload.memberTrend.sampleCount : "—"}</strong></div></div>
          {trendPoints.length ? <div className="faction-inactivity-history-scroll" role="region" aria-label="All sampled member inactivity observations" tabIndex={0}>
            <ol className="faction-inactivity-points">{trendPoints.map(point => <li key={point.capturedAt} className={point.classification}>
              <div className="faction-inactivity-point-time">{formatAt(point.capturedAt)}</div>
              <div className="faction-inactivity-point-track" aria-hidden="true"><i style={{ width: (point.elapsedSeconds === null ? 0 : Math.max(3, point.elapsedSeconds / trendMaximum * 100)) + "%" }} /></div>
              <div className="faction-inactivity-point-value"><strong>{factionElapsedDuration(point.elapsedSeconds)}</strong><span>{factionInactivityLabel(point.classification)}</span></div>
            </li>)}</ol>
          </div> : <div className="historical-empty"><strong>No sampled last-action history for this member.</strong><span>Unknown timestamps remain unknown. The next completed public roster will add another observation.</span></div>}
          <p className="faction-inactivity-footnote">Showing all {trendPoints.length} returned observations for this range{payload?.historyTruncated ? "; older samples were omitted at the 180-snapshot history cap" : ""}. Last-action age is recalculated at each snapshot; a missing timestamp is never counted as inactivity.</p>
        </div>
        <p className="faction-inactivity-provenance">Range: {payload?.historyRangeDays ?? rangeDays} days · sample spacing: {payload?.samplingIntervalHours ?? (rangeDays === 7 ? 1 : rangeDays === 30 ? 4 : 24)} hour(s) · {payload?.sampledSnapshotCount ?? 0} completed roster samples{payload?.historyTruncated ? " · oldest samples omitted at the history cap" : ""}.</p>
      </section>
      <section className="halloween-panel faction-activity-panel faction-member-drilldown" aria-label="Selected faction member profile">
        <div className="faction-directory-heading">
          <div><div className="halloween-status"><i /> PUBLIC MEMBER PROFILE</div><h2>Member drilldown</h2><p>Latest public roster context, recorded membership observations and this member's sampled changes.</p></div>
        </div>
        {visibleMemberProfile ? <>
          <div className="faction-weekly-member-meta">
            <article><small>MEMBER</small><strong>{visibleMemberProfile.name}</strong><span>#{visibleMemberProfile.userId} · Level {visibleMemberProfile.level ?? "—"}</span></article>
            <article><small>POSITION</small><strong>{visibleMemberProfile.position || "Unavailable"}</strong><span>Observed in roster {formatAt(visibleMemberProfile.rosterCapturedAt)}</span></article>
            <article><small>LAST ACTION</small><strong>{visibleMemberProfile.elapsedSeconds === null ? "Unknown" : factionElapsedDuration(visibleMemberProfile.elapsedSeconds) + " ago"}</strong><span>{visibleMemberProfile.lastActionAt ? formatAt(visibleMemberProfile.lastActionAt) : "Timestamp unavailable"} · {factionInactivityLabel(visibleMemberProfile.classification)}</span></article>
            <article><small>PUBLIC ACTIVITY STATE</small><strong>{visibleMemberProfile.lastActionStatus || "Unknown"}</strong><span>Status: {visibleMemberProfile.statusDescription || visibleMemberProfile.statusState || "Unknown"}</span></article>
            <article><small>MEMBERSHIP OBSERVED</small><strong>{visibleMemberProfile.firstSeenAt ? formatAt(visibleMemberProfile.firstSeenAt) : "Unavailable"}</strong><span>{visibleMemberProfile.estimatedJoinedAt ? "Estimated join: " + formatAt(visibleMemberProfile.estimatedJoinedAt) : "No estimated join date recorded"}</span></article>
            <article><small>STATUS DETAILS</small><strong>{visibleMemberProfile.statusDetails || visibleMemberProfile.statusDescription || "Unknown"}</strong><span>{visibleMemberProfile.statusUntil ? "Status timer: " + visibleMemberProfile.statusUntil : "No status timer recorded"}</span></article>
            <article><small>FACTION FLAGS</small><strong>{visibleMemberProfile.isOnWall === null && visibleMemberProfile.isInOc === null && visibleMemberProfile.hasEarlyDischarge === null ? "Unknown" : [visibleMemberProfile.isOnWall === true ? "Wall" : null, visibleMemberProfile.isInOc === true ? "Organized crime" : null, visibleMemberProfile.hasEarlyDischarge === true ? "Early discharge" : null].filter(Boolean).join(" · ") || "None reported"}</strong><span>Missing flags remain unknown in the source snapshot.</span></article>
            <article><small>REVIVE SETTING</small><strong>{visibleMemberProfile.reviveSetting || "Unknown"}</strong><span>{visibleMemberProfile.observedChangeCount} changes observed in this range{visibleMemberProfile.lastObservedChangeAt ? " · latest " + formatAt(visibleMemberProfile.lastObservedChangeAt) : ""}</span></article>
          </div>
          <div className="faction-weekly-member-capture">
            <span>Last-action trend: <strong>{payload?.memberTrend.knownSampleCount ?? "—"} known / {payload?.memberTrend.sampleCount ?? "—"} samples</strong></span>
            <span>Latest roster: <strong>{formatAt(visibleMemberProfile.rosterCapturedAt)}</strong></span>
            {visibleMemberProfile.leftObservedAt && <span>Departure observed: <strong>{formatAt(visibleMemberProfile.leftObservedAt)}</strong></span>}
          </div>
          <h3>Recent sampled changes</h3>
          {visibleMemberEvents.length ? <ol className="faction-activity-list">{visibleMemberEvents.map(event => <li key={event.id} className={"faction-activity-event " + event.eventType}>
            <div className="faction-activity-event-marker" aria-hidden="true" />
            <div className="faction-activity-event-main"><div className="faction-activity-event-top"><span>{factionActivityLabels[event.eventType]}</span><time dateTime={event.occurredAt}>{formatAt(event.occurredAt)}</time></div><p>{event.detail}</p>{(event.previousValue !== null || event.currentValue !== null) && <div className="faction-activity-transition"><span>{event.previousValue ?? "Unknown"}</span><b>→</b><span>{event.currentValue ?? "Unknown"}</span></div>}</div>
          </li>)}</ol> : <p className="field-hint">No sampled changes for this member in the selected range.</p>}
          {visibleMemberProfile.memberEventsTruncated && <p className="faction-inactivity-footnote">The member change list is capped at the 10 most recent observations or the upstream history scan limit.</p>}
        </> : <div className="historical-empty"><strong>No member profile is available.</strong><span>Select a member in the inactivity trend control after a completed roster has been captured.</span></div>}
      </section>
      <section className="halloween-panel faction-activity-panel">
        <div className="faction-directory-heading">
          <div><div className="halloween-status"><i /> SAMPLED SNAPSHOT-TO-SNAPSHOT CHANGES</div><h2>Faction activity timeline</h2><p>Membership and public roster changes across the selected range. Up to 500 recent events are returned.</p></div>
          <div className="faction-activity-controls">
            <input aria-label="Search faction activity" placeholder="Search member or change…" value={search} onChange={event => setSearch(event.target.value)} />
            <select aria-label="Filter faction activity" value={filter} onChange={event => setFilter(event.target.value as FactionActivityFilter)}>
              <option value="all">All changes</option><option value="membership">Membership</option><option value="status">Activity &amp; status</option><option value="flags">Wall / OC flags</option><option value="settings">Revive settings</option><option value="position">Position</option>
            </select>
          </div>
        </div>
        {busy && !payload ? <p className="historical-key-muted">Loading sampled faction history…</p> : events.length ? (
          <>
          <p className="faction-inactivity-footnote">Showing {Math.min(visibleEventCount, events.length)} of {events.length} matching events.</p>
          <ol className="faction-activity-list">
            {events.slice(0, visibleEventCount).map(event => <li key={event.id} className={"faction-activity-event " + event.eventType}>
              <div className="faction-activity-event-marker" aria-hidden="true" />
              <div className="faction-activity-event-main">
                <div className="faction-activity-event-top"><span>{factionActivityLabels[event.eventType]}</span><time dateTime={event.occurredAt}>{formatAt(event.occurredAt)}</time></div>
                <strong>{event.memberName}</strong><small>#{event.userId}</small>
                <p>{event.detail}</p>
                {(event.previousValue !== null || event.currentValue !== null) && <div className="faction-activity-transition"><span>{event.previousValue ?? "Unknown"}</span><b>→</b><span>{event.currentValue ?? "Unknown"}</span></div>}
              </div>
            </li>)}
          </ol>
          {visibleEventCount < events.length && <button type="button" className="secondary-button" onClick={() => setVisibleEventCount(count => Math.min(events.length, count + 50))}>Show 50 more events</button>}
          </>
        ) : <div className="historical-empty"><strong>{payload?.comparisonStatus === "compared" ? (payload.events.length ? "No changes match this filter." : "No changes observed in this sampled range.") : "Activity comparison is preparing."}</strong><span>{payload?.comparisonStatus === "compared" ? "The feed includes changes visible between sampled completed roster snapshots." : "A second completed roster is required before snapshot-to-snapshot changes can be reported."}</span></div>}
        {payload?.eventsTruncated && <p className="faction-inactivity-footnote">The timeline reached a response or change-scan cap. Narrow the range or filter by member to focus the view.</p>}
      </section>
      <footer className="module-footer"><span>Signed in as {playerName} · Public roster history only</span></footer>
    </main>
  )
}

function FactionCompanyDirectory({ playerName, onNavigate, apiBase, sessionToken }: FactionWorkspaceProps) {
  const [directory, setDirectory] = useState<FactionDirectoryPayload | null>(null)
  const [members, setMembers] = useState<FactionMemberSummary[]>([])
  const [search, setSearch] = useState("")
  const [busy, setBusy] = useState(true)
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [selectedHistory, setSelectedHistory] = useState<FactionDirectorHistory | null>(null)
  const [error, setError] = useState("")

  const loadDirectory = async () => {
    setBusy(true); setError("")
    try {
      const response = await fetch(apiBase + "/api/faction/directors", { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string } & Partial<FactionDirectoryPayload>
      if (!response.ok) throw new Error(payload.error || "Could not load the faction company directory.")
      setDirectory({
        directors: Array.isArray(payload.directors) ? payload.directors : [],
        weeklyStarCounts: Array.isArray(payload.weeklyStarCounts) ? payload.weeklyStarCounts : [],
        weeklyStarCountsCapturedAt: payload.weeklyStarCountsCapturedAt || "",
        generatedAt: payload.generatedAt || "",
        source: payload.source || "Faction directory cache",
      })
      const memberResponse = await fetch(apiBase + "/api/dashboard-members", { headers: { Authorization: "Bearer " + sessionToken } })
      const memberPayload = await memberResponse.json() as { error?: string; members?: FactionMemberSummary[] }
      if (!memberResponse.ok) throw new Error(memberPayload.error || "Could not load the active faction member roster.")
      setMembers(Array.isArray(memberPayload.members) ? memberPayload.members : [])
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load the faction company directory.") }
    finally { setBusy(false) }
  }

  const refreshDirectory = async () => {
    if (refreshBusy) return
    setRefreshBusy(true); setError("")
    try {
      const response = await fetch(apiBase + "/api/faction/directors", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionToken },
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not refresh the faction directory.")
      await loadDirectory()
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not refresh the faction directory.") }
    finally { setRefreshBusy(false) }
  }

  const loadDirectorHistory = async (director: FactionDirectorSummary) => {
    setHistoryBusy(true); setError(""); setSelectedHistory(null)
    try {
      const response = await fetch(apiBase + "/api/faction/compare?playerId=" + encodeURIComponent(director.playerId), { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string; director?: FactionDirectorSummary; history?: FactionDirectorHistory["history"]; stockHistoryAvailable?: boolean }
      if (!response.ok) throw new Error(payload.error || "Could not load this director's historical company data.")
      if (!payload.director) throw new Error("The faction directory did not return this director's company profile.")
      setSelectedHistory({ director: payload.director, history: payload.history || [], stockHistoryAvailable: payload.stockHistoryAvailable === true })
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load this director's historical company data.") }
    finally { setHistoryBusy(false) }
  }

  useEffect(() => { void loadDirectory() }, [apiBase, sessionToken])

  const directors = (directory?.directors || []).filter(director => {
    const term = search.trim().toLowerCase()
    return !term || [director.directorName, director.companyName, director.companyType, director.playerId, director.companyId].some(value => String(value ?? "").toLowerCase().includes(term))
  })
  const filteredMembers = members.filter(member => {
    const term = search.trim().toLowerCase()
    return !term || [member.playerName, member.playerId, member.companyName, member.companyType].some(value => String(value ?? "").toLowerCase().includes(term))
  })
  const totalWeeklyIncome = (directory?.directors || []).reduce((sum, director) => sum + (typeof director.weeklyIncome === "number" ? director.weeklyIncome : 0), 0)
  const totalDailyIncome = (directory?.directors || []).reduce((sum, director) => sum + (typeof director.dailyIncome === "number" ? director.dailyIncome : 0), 0)
  const knownWeekly = (directory?.directors || []).filter(director => typeof director.weeklyIncome === "number").length
  const knownDaily = (directory?.directors || []).filter(director => typeof director.dailyIncome === "number").length
  const money = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : "$" + Math.round(value).toLocaleString()

  return (
    <main className="module-page faction-module">
      <header className="module-topbar"><a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); onNavigate("/") }}><span className="portal-brand-mark">NF</span><span><strong>Naughty Family</strong></span></a><button type="button" onClick={() => onNavigate("/")}>← Return to portal</button></header>
      <section className="module-heading"><h1>Faction</h1><p>Directors, companies and income across the faction.</p></section>
      {error && <p className="settings-feedback error" role="alert">{error}</p>}
      <section className="faction-toolbar">
        <div><small>FACTION COMPANY DIRECTORY</small><strong>{directory?.directors.length ?? 0} confirmed director accounts</strong><span>{directory?.source || "Loading directory source…"}</span></div>
        <div className="live-toolbar-actions"><button type="button" onClick={() => void loadDirectory()} disabled={busy}>{busy ? "Refreshing cache…" : "Reload directory ↻"}</button><button type="button" onClick={() => void refreshDirectory()} disabled={refreshBusy}>{refreshBusy ? "Syncing Torn…" : "Sync from Torn"}</button></div>
      </section>
      <section className="faction-metric-grid">
        <article><small>ACTIVE FACTION MEMBERS</small><strong>{members.length || (busy ? "—" : 0)}</strong><span>Active portal accounts associated with this faction</span></article>
        <article><small>KNOWN DAILY INCOME</small><strong>{directory ? money(totalDailyIncome) : "—"}</strong><span>{knownDaily} of {directory?.directors.length ?? 0} with income data</span></article>
        <article><small>KNOWN WEEKLY INCOME</small><strong>{directory ? money(totalWeeklyIncome) : "—"}</strong><span>{knownWeekly} of {directory?.directors.length ?? 0} with income data</span></article>
      </section>
      <section className="halloween-panel faction-directory-panel">
        <div className="faction-directory-heading"><div><div className="halloween-status"><i /> DIRECTOR DIRECTORY</div><h2>Company leadership</h2><p>Ranked by cached weekly income. Missing financial fields remain unavailable rather than being treated as zero.</p></div><input aria-label="Search faction directors" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search director, company, or ID…" /></div>
        {busy && !directory ? <p className="historical-key-muted">Loading the faction directory…</p> : directors.length ? (
          <div className="historical-leaderboard">
            <table><thead><tr><th>DIRECTOR</th><th>COMPANY</th><th>TYPE</th><th>STARS</th><th>DAILY INCOME</th><th>WEEKLY INCOME</th><th>UPDATED</th><th>HISTORY</th></tr></thead><tbody>
              {directors.map(director => <tr key={director.playerId + ":" + director.companyId}>
                <td><strong>{director.directorName}</strong><small>#{director.playerId}</small></td>
                <td><strong>{director.companyName || "Company #" + director.companyId}</strong><small>ID {director.companyId}</small></td>
                <td>{director.companyType || "—"}</td>
                <td>{director.starRating === null ? "—" : director.starRating.toFixed(1)}</td>
                <td>{money(director.dailyIncome)}</td>
                <td>{money(director.weeklyIncome)}</td>
                <td>{director.fetchedAt ? new Date(director.fetchedAt).toLocaleString() : "—"}</td>
                <td><button type="button" className="faction-history-button" disabled={historyBusy} onClick={() => void loadDirectorHistory(director)}>{historyBusy ? "Loading…" : "View history"}</button></td>
              </tr>)}
            </tbody></table>
          </div>
        ) : <div className="historical-empty"><strong>{directory?.directors.length ? "No directors match that search." : "No faction director records are available yet."}</strong><span>{directory?.directors.length ? "Try a director name, company name, or Torn ID." : "Use Sync from Torn to refresh the directory with your saved faction login key."}</span></div>}
      </section>
      {selectedHistory && <section className="halloween-panel faction-history-panel">
        <div className="faction-directory-heading"><div><div className="halloween-status"><i /> DIRECTOR HISTORY</div><h2>{selectedHistory.director.companyName}</h2><p>{selectedHistory.director.directorName} · Company #{selectedHistory.director.companyId} · {selectedHistory.history.length} saved snapshots</p></div><button type="button" className="faction-history-button" onClick={() => setSelectedHistory(null)}>Close history</button></div>
        <div className="coverage-grid">
          <div><small>LATEST DAILY INCOME</small><strong>{money(selectedHistory.history.at(-1)?.dailyIncome ?? null)}</strong><span>From the latest shared snapshot</span></div>
          <div><small>LATEST WEEKLY INCOME</small><strong>{money(selectedHistory.history.at(-1)?.weeklyIncome ?? null)}</strong><span>From the latest shared snapshot</span></div>
          <div><small>STOCK HISTORY</small><strong>{selectedHistory.stockHistoryAvailable ? "Shared" : "Not shared"}</strong><span>Stock details follow the director's sharing permissions</span></div>
        </div>
        <div className="historical-leaderboard">
          {selectedHistory.history.length ? <table><thead><tr><th>SNAPSHOT DAY</th><th>DAILY INCOME</th><th>WEEKLY INCOME</th><th>DAILY PROFIT</th><th>STOCK QUANTITY</th></tr></thead><tbody>
            {selectedHistory.history.slice(-30).slice().reverse().map(point => <tr key={point.day}>
              <td>{point.day}</td><td>{money(point.dailyIncome)}</td><td>{money(point.weeklyIncome)}</td><td>{money(point.dailyProfit)}</td><td>{point.stockQuantity === null ? "—" : point.stockQuantity.toLocaleString()}</td>
            </tr>)}
          </tbody></table> : <div className="historical-empty"><strong>No historical snapshots are available.</strong><span>This director has not accumulated enough saved history yet, or no history has been shared with your account.</span></div>}
        </div>
      </section>}
      <section className="halloween-panel faction-roster-panel">
        <div className="faction-directory-heading"><div><div className="halloween-status"><i /> ACTIVE FACTION ROSTER</div><h2>Naughty Souls members</h2><p>Portal accounts currently associated with Naughty Souls. The timestamp shows the last successful Torn faction-membership verification recorded for each account.</p></div></div>
        <div className="historical-leaderboard">
          {busy && !members.length ? <p className="historical-key-muted">Loading the active member roster…</p> : filteredMembers.length ? <table><thead><tr><th>MEMBER</th><th>TORN ID</th><th>COMPANY</th><th>COMPANY TYPE</th><th>MEMBERSHIP VERIFIED</th></tr></thead><tbody>
            {filteredMembers.map(member => <tr key={member.playerId}>
              <td><strong>{member.playerName}</strong></td>
              <td>#{member.playerId}</td>
              <td>{member.companyName || "—"}</td>
              <td>{member.companyType || "—"}</td>
              <td>{member.membershipVerifiedAt ? new Date(member.membershipVerifiedAt).toLocaleString() : "Not verified"}</td>
            </tr>)}
          </tbody></table> : <div className="historical-empty"><strong>No matching faction members.</strong><span>{members.length ? "Try another name, Torn ID, or company search." : "No active dashboard accounts are currently associated with this faction."}</span></div>}
        </div>
      </section>
      <section className="faction-star-panel">
        <div><small>WEEKLY STAR DISTRIBUTION</small><strong>Faction company ratings</strong><span>{directory?.weeklyStarCountsCapturedAt ? "Captured " + new Date(directory.weeklyStarCountsCapturedAt).toLocaleString() : "No weekly snapshot timestamp available"}</span></div>
        <div className="faction-star-list">
          {(directory?.weeklyStarCounts || []).slice().sort((a, b) => b.starRating - a.starRating).map(item => <div key={item.starRating}><span>{item.starRating.toFixed(1)} stars</span><div><i style={{ width: Math.min(100, item.companyCount / Math.max(1, ...(directory?.weeklyStarCounts || []).map(value => value.companyCount)) * 100) + "%" }} /></div><strong>{item.companyCount}</strong></div>)}
          {!directory?.weeklyStarCounts.length && <span className="settings-form-hint">Weekly star-rating data will appear after the Sunday snapshot.</span>}
        </div>
      </section>
      <footer className="module-footer"><span>Signed in as {playerName} · {directory?.generatedAt ? "Updated " + new Date(directory.generatedAt).toLocaleString() : "Waiting for directory data"}</span></footer>
    </main>
  )
}

export function HalloweenWorkspace({ playerName, onNavigate, apiBase, sessionToken }: Pick<WorkspaceProps, "playerName" | "onNavigate"> & { apiBase: string; sessionToken: string }) {
  const eventYear = new Date().getUTCFullYear()
  const [tab, setTab] = useState<"live" | "historical">("live")
  const [historicalYear, setHistoricalYear] = useState("all")
  const [availableEventYears, setAvailableEventYears] = useState<number[]>([])
  const [availableEventYearsBusy, setAvailableEventYearsBusy] = useState(true)
  const [selectedComparePlayerId, setSelectedComparePlayerId] = useState("")
  const [personalWindow, setPersonalWindow] = useState<HalloweenMemberEventWindow | null>(null)
  const [personalWindowYear, setPersonalWindowYear] = useState<number | null>(null)
  const [personalStartTime, setPersonalStartTime] = useState("")
  const [eventWindowLocked, setEventWindowLocked] = useState(false)
  const [eventWindowBusy, setEventWindowBusy] = useState(false)
  const [eventWindowError, setEventWindowError] = useState("")
  const [eventWindowNotice, setEventWindowNotice] = useState("")
  const [historicalKeyStatus, setHistoricalKeyStatus] = useState<{ connected: boolean; previouslyConsented: boolean; key: { lastFour: string; accessLevel: string; consentVersion: string; consentedAt: string; lastValidatedAt: string } | null } | null>(null)
  const [historicalKeyBusy, setHistoricalKeyBusy] = useState(false)
  const [historicalKeyMessage, setHistoricalKeyMessage] = useState("")
  const [historicalKeyError, setHistoricalKeyError] = useState("")
  const [live, setLive] = useState<HalloweenLivePayload | null>(null)
  const [liveBusy, setLiveBusy] = useState(true)
  const [liveCaptureBusy, setLiveCaptureBusy] = useState(false)
  const [liveError, setLiveError] = useState("")
  const [archive, setArchive] = useState<HalloweenArchivePayload | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState("")
  const [collectBusy, setCollectBusy] = useState(false)
  const [collectMessage, setCollectMessage] = useState("")
  const [selectedMember, setSelectedMember] = useState<{ playerId: string; playerName: string } | null>(null)
  const [memberDetail, setMemberDetail] = useState<{ collection: { status: string; coverage: string; logsCollected?: number; completedEventYears?: number[]; recordedEventYears?: number[] }; dailyActivity: Array<{ eventYear?: number; eventDay: string; totalHits: number; relevantLogs: number }>; metrics: Pick<HalloweenEventMetrics, "fhcsUsed" | "greenEggsUsed" | "energyCansUsed"> | null; logs: Array<{ eventYear?: number; logId: string; timestamp: number; title: string; category: string; labels: string[]; isHit: boolean; details: Record<string, unknown> | null }> } | null>(null)
  const [memberDetailBusy, setMemberDetailBusy] = useState(false)
  const autoCollectionYearRef = useRef<number | null>(null)
  const archiveRequestRef = useRef(0)

  const historicalCollectionYear = historicalYear === "all"
    ? archive?.eventYears?.[0] ?? null
    : Number.isInteger(Number(historicalYear)) ? Number(historicalYear) : null
  const loadHistoricalKeyStatus = async () => {
    try {
      const response = await fetch(apiBase + "/api/me/halloween/key", { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string; connected?: boolean; previouslyConsented?: boolean; key?: { lastFour: string; accessLevel: string; consentVersion: string; consentedAt: string; lastValidatedAt: string } | null }
      if (!response.ok) throw new Error(payload.error || "Could not load your Halloween key status.")
      setHistoricalKeyStatus({ connected: payload.connected === true, previouslyConsented: payload.previouslyConsented === true, key: payload.key ?? null })
    } catch (caught) { setHistoricalKeyError(caught instanceof Error ? caught.message : "Could not load your Halloween key status.") }
  }

  const loadArchive = async (yearScope: string = (tab === "historical" ? historicalYear : String(eventYear))) => {
    const requestId = ++archiveRequestRef.current
    setArchiveBusy(true)
    setArchiveError("")
    setArchive(null)
    try {
      const response = await fetch(apiBase + "/api/me/halloween/archive?year=" + encodeURIComponent(yearScope), { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string } & Partial<HalloweenArchivePayload>
      if (!response.ok) throw new Error(payload.error || "Could not load the faction Halloween archive.")
      if (yearScope !== "all" && !payload.event) throw new Error("This Halloween event year is not configured yet.")
      if (requestId !== archiveRequestRef.current) return
      setArchive({
        event: payload.event ?? null,
        events: payload.events ?? (payload.event ? [payload.event] : []),
        eventYears: payload.eventYears ?? [],
        myWindow: payload.myWindow ?? null,
        leaderboard: payload.leaderboard ?? [],
        myCollection: payload.myCollection ?? null,
        myEventMetrics: payload.myEventMetrics ?? null,
        myExchangeMarketValue: payload.myExchangeMarketValue ?? null,
        eventTotals: payload.eventTotals ?? null,
        memberComparisons: payload.memberComparisons ?? [],
      })
      if (yearScope !== "all" && payload.myWindow) {
        setPersonalWindow(payload.myWindow)
        setPersonalWindowYear(Number(yearScope))
        if (payload.myWindow.startTime) setPersonalStartTime(payload.myWindow.startTime)
      }
    } catch (caught) {
      if (requestId === archiveRequestRef.current) setArchiveError(caught instanceof Error ? caught.message : "Could not load the faction Halloween archive.")
    } finally {
      if (requestId === archiveRequestRef.current) setArchiveBusy(false)
    }
  }

  const loadLive = async () => {
    setLiveBusy(true); setLiveError("")
    try {
      const response = await fetch(apiBase + "/api/me/halloween/live?year=" + eventYear, { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string } & Partial<HalloweenLivePayload>
      if (!response.ok) throw new Error(payload.error || "Could not load the live Halloween leaderboard.")
      if (!payload.event) throw new Error("This Halloween event year is not configured yet.")
      setLive({
        event: payload.event,
        myWindow: payload.myWindow ?? null,
        leaderboard: Array.isArray(payload.leaderboard) ? payload.leaderboard : [],
        mySnapshot: payload.mySnapshot ?? null,
      })
      if (payload.myWindow) { setPersonalWindow(payload.myWindow); if (payload.myWindow.startTime) setPersonalStartTime(payload.myWindow.startTime) }
    } catch (caught) { setLiveError(caught instanceof Error ? caught.message : "Could not load the live Halloween leaderboard.") }
    finally { setLiveBusy(false) }
  }

  const loadMemberDetail = async (member: { playerId: string; playerName: string }) => {
    setSelectedMember(member); setMemberDetail(null); setMemberDetailBusy(true); setArchiveError("")
    try {
      const yearScope = tab === "historical" ? historicalYear : String(eventYear)
      const response = await fetch(apiBase + "/api/me/halloween/members/" + encodeURIComponent(member.playerId) + "?year=" + encodeURIComponent(yearScope), { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string; collection?: { status: string; coverage: string; logsCollected?: number; completedEventYears?: number[]; recordedEventYears?: number[] }; dailyActivity?: Array<{ eventYear?: number; eventDay: string; totalHits: number; relevantLogs: number }>; metrics?: Pick<HalloweenEventMetrics, "fhcsUsed" | "greenEggsUsed" | "energyCansUsed"> | null; logs?: Array<{ eventYear?: number; logId: string; timestamp: number; title: string; category: string; labels: string[]; isHit: boolean; details: Record<string, unknown> | null }> }
      if (!response.ok) throw new Error(payload.error || "Could not load this member's event history.")
      setMemberDetail({ collection: payload.collection || { status: "not_collected", coverage: "not_collected" }, dailyActivity: payload.dailyActivity || [], metrics: payload.metrics ?? null, logs: payload.logs || [] })
    } catch (caught) { setArchiveError(caught instanceof Error ? caught.message : "Could not load this member's event history.") }
    finally { setMemberDetailBusy(false) }
  }

  const loadPersonalEventWindow = async (year = eventYear) => {
    try {
      const response = await fetch(apiBase + "/api/me/halloween/event-window?year=" + year, { headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string; myWindow?: HalloweenMemberEventWindow | null; locked?: boolean }
      if (!response.ok) throw new Error(payload.error || "Could not load your personal event time.")
      setPersonalWindow(payload.myWindow ?? null)
      setPersonalWindowYear(year)
      setPersonalStartTime(payload.myWindow?.startTime ?? "")
      setEventWindowLocked(payload.locked === true)
      setEventWindowError("")
    } catch (caught) { setEventWindowError(caught instanceof Error ? caught.message : "Could not load your personal event time.") }
  }

  const savePersonalEventWindow = async () => {
    const targetYear = personalWindowYear ?? eventYear
    if (!personalStartTime || eventWindowBusy || eventWindowLocked) return
    setEventWindowBusy(true); setEventWindowError(""); setEventWindowNotice("")
    try {
      const response = await fetch(apiBase + "/api/me/halloween/event-window", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ year: targetYear, startTime: personalStartTime }),
      })
      const payload = await response.json() as { error?: string; saved?: boolean; locked?: boolean; myWindow?: HalloweenMemberEventWindow }
      if (!response.ok) throw new Error(payload.error || "Could not save your personal event time.")
      setPersonalWindow(payload.myWindow ?? null)
      setPersonalWindowYear(targetYear)
      setEventWindowLocked(payload.locked === true)
      setEventWindowNotice("Your " + targetYear + " historical event start time is confirmed. The end time uses the same TCT clock time on the event's final day.")
      if (tab === "live") await Promise.all([loadLive(), loadArchive(String(targetYear))])
      else await loadArchive(historicalYear)
    } catch (caught) { setEventWindowError(caught instanceof Error ? caught.message : "Could not save your personal event time.") }
    finally { setEventWindowBusy(false) }
  }

  useEffect(() => {
    const targetYear = tab === "historical" ? historicalCollectionYear : eventYear
    if (targetYear !== null) void loadPersonalEventWindow(targetYear)
  }, [tab, historicalYear, historicalCollectionYear, eventYear, apiBase, sessionToken])
  useEffect(() => {
    if (tab === "live") {
      void loadLive()
      void loadArchive(String(eventYear))
    }
  }, [tab, eventYear, apiBase, sessionToken])
  useEffect(() => { void loadHistoricalKeyStatus() }, [apiBase, sessionToken])
  useEffect(() => {
    let cancelled = false
    const loadAvailableEventYears = async () => {
      setAvailableEventYearsBusy(true)
      try {
        const response = await fetch(apiBase + "/api/me/halloween/archive?year=all", { headers: { Authorization: "Bearer " + sessionToken } })
        const payload = await response.json() as { error?: string; eventYears?: number[] }
        if (!response.ok) throw new Error(payload.error || "Could not load available Halloween years.")
        if (!cancelled) {
          const years = Array.isArray(payload.eventYears)
            ? payload.eventYears.map(Number).filter(year => Number.isInteger(year) && year >= 2000 && year <= 2100)
            : []
          setAvailableEventYears(Array.from(new Set(years)).sort((a, b) => b - a))
        }
      } catch {
        if (!cancelled) setAvailableEventYears([])
      } finally {
        if (!cancelled) setAvailableEventYearsBusy(false)
      }
    }
    void loadAvailableEventYears()
    return () => { cancelled = true }
  }, [apiBase, sessionToken])
  useEffect(() => { if (tab === "historical") void loadArchive(historicalYear) }, [tab, historicalYear, apiBase, sessionToken])
  useEffect(() => { setSelectedComparePlayerId("") }, [tab, historicalYear, eventYear])

  const removeHistoricalKey = async () => {
    if (historicalKeyBusy || !window.confirm("Disconnect your saved member key from Halloween historical collection? Previously collected Halloween records remain in the shared faction archive.")) return
    setHistoricalKeyBusy(true); setHistoricalKeyError(""); setHistoricalKeyMessage("")
    try {
      const response = await fetch(apiBase + "/api/me/halloween/key", { method: "DELETE", headers: { Authorization: "Bearer " + sessionToken } })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not disconnect your saved portal key.")
      setHistoricalKeyMessage("Your key has been disconnected. Previously collected faction records were retained.")
      await Promise.all([loadHistoricalKeyStatus(), loadArchive()])
    } catch (caught) { setHistoricalKeyError(caught instanceof Error ? caught.message : "Could not disconnect your saved portal key.") }
    finally { setHistoricalKeyBusy(false) }
  }

  const startHistoricalCollection = async () => {
    const targetYear = historicalCollectionYear
    if (collectBusy || targetYear === null || personalWindowYear !== targetYear || !personalWindow?.configured) return
    setCollectBusy(true); setArchiveError(""); setCollectMessage("")
    try {
      const response = await fetch(apiBase + "/api/me/halloween/collect", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ year: targetYear }),
      })
      const payload = await response.json() as { error?: string; queued?: boolean; alreadyComplete?: boolean; logCollection?: { status: string; logsCollected: number }; attackCollection?: { status: string; attacksReviewed: number } }
      if (!response.ok) throw new Error(payload.error || "Could not start historical collection.")
      setCollectMessage(payload.alreadyComplete
        ? "Your " + targetYear + " event logs and detailed attack outcomes are already up to date."
        : "Your " + targetYear + " event logs and detailed attacks are queued independently. Attack totals, the zero-treat histogram bucket and Revitalize metrics will update when collection completes.")
      await loadArchive(historicalYear)
    } catch (caught) { setArchiveError(caught instanceof Error ? caught.message : "Could not start historical collection.") }
    finally { setCollectBusy(false) }
  }

  const captureLiveSnapshot = async () => {
    if (liveCaptureBusy) return
    setLiveCaptureBusy(true); setLiveError("")
    try {
      const response = await fetch(apiBase + "/api/me/halloween/live-snapshot", {
        method: "POST",
        headers: { Authorization: "Bearer " + sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ year: eventYear }),
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not capture your live Halloween summary.")
      await loadLive()
    } catch (caught) { setLiveError(caught instanceof Error ? caught.message : "Could not capture your live Halloween summary.") }
    finally { setLiveCaptureBusy(false) }
  }

  const coverageLabel = (coverage: string) => coverage === "complete" ? "Complete" : coverage === "collecting" ? "Collecting" : coverage === "partial" ? "Partial" : "Not collected"
  const maxDailyHits = Math.max(1, ...(memberDetail?.dailyActivity || []).map(day => Number(day.totalHits || 0)))
  const formatWhen = (timestamp: number) => new Date(timestamp * 1000).toLocaleString()
  const personalStartMs = personalWindow?.startAt ? Date.parse(personalWindow.startAt) : Number.NaN
  const personalEndMs = personalWindow?.endAt ? Date.parse(personalWindow.endAt) : Number.NaN
  const nowMs = Date.now()
  const personalEventPhase = !personalWindow?.configured ? "TIME SLOT REQUIRED" : nowMs < personalStartMs ? "UPCOMING FOR YOU" : nowMs < personalEndMs ? "ACTIVE FOR YOU" : "YOUR EVENT WINDOW CONCLUDED"
  const canCapturePersonalSnapshot = Boolean(personalWindow?.configured && nowMs >= personalStartMs && nowMs < personalEndMs)
  const historicalKeyConnected = Boolean(historicalKeyStatus?.connected)
  useEffect(() => {
    if (tab !== "historical" || historicalYear === "all") return
    const targetYear = Number(historicalYear)
    if (!Number.isInteger(targetYear) || !historicalKeyConnected ||
        archive?.event?.eventYear !== targetYear ||
        personalWindowYear !== targetYear || !personalWindow?.configured || collectBusy) return
    if (autoCollectionYearRef.current === targetYear) return
    autoCollectionYearRef.current = targetYear
    // The server checks both the event-log job and versioned detailed-attack job.
    // It queues only incomplete work and returns alreadyComplete for a finished year.
    void startHistoricalCollection()
  }, [tab, historicalYear, historicalKeyConnected, archive?.event?.eventYear,
    personalWindowYear, personalWindow?.configured, collectBusy])
  const archiveYearLabel = tab === "live" ? String(eventYear) : historicalYear === "all" ? "ALL RECORDED YEARS" : historicalYear
  const revitalizeMetricsReady = (archive?.eventTotals?.revitalizeCoveredMemberYears ?? archive?.eventTotals?.revitalizeCoveredMembers ?? 0) > 0
  const revitalizeProcRateLabel = (metrics: HalloweenEventMetrics | null | undefined) => {
    const rate = calculateHalloweenRevitalizeProcRate(metrics)
    return rate === null ? "—" : rate.toFixed(2) + "%"
  }
  const perkMetricsReady = archive?.myCollection?.coverage === "complete" && archive.myEventMetrics !== null
  const treatMultiplierOpportunities = archive?.myEventMetrics
    ? calculateHalloweenTreatMultiplierEligibleAwards(archive.myEventMetrics)
    : 0
  const basketExchangeOpportunities = archive?.myEventMetrics?.basketExchangeItems ?? 0
  const halloweenEffectiveProcRateLabel = (procs: number, opportunities: number) => {
    if (!perkMetricsReady) return "—"
    const rate = calculateHalloweenEffectiveProcRate(procs, opportunities)
    return rate === null ? "—" : rate.toFixed(2) + "%"
  }
  const halloweenEffectiveProcRateDetail = (procs: number, opportunities: number, opportunityLabel: string) => {
    if (!perkMetricsReady) return "Event-log coverage incomplete"
    return opportunities > 0
      ? procs.toLocaleString() + " procs / " + opportunities.toLocaleString() + " " + opportunityLabel
      : "No eligible " + opportunityLabel + " recorded"
  }
  const eventMetricsReady = (archive?.eventTotals?.coveredMembers ?? 0) > 0
  const eventMetric = (value: number | undefined) => eventMetricsReady && value !== undefined ? value.toLocaleString() : "—"
  const attackOutcomesReady = archive?.myCollection?.attackOutcomesStatus === "complete"
  const treatHistogramRows = attackOutcomesReady && archive?.myEventMetrics
    ? Object.entries(archive.myEventMetrics.treatsByAttack)
      .map(([treats, count]) => ({ treats: Number(treats), count: Number(count) }))
      .filter(row => Number.isInteger(row.treats) && row.treats >= 0 && Number.isFinite(row.count) && row.count >= 0)
      .sort((a, b) => a.treats - b.treats)
    : []
  const maxTreatHistogramCount = Math.max(1, ...treatHistogramRows.map(row => row.count))
  const exchangeMarketValue = archive?.myExchangeMarketValue ?? null
  const memberDetailYearScope = tab === "historical" ? historicalYear : String(eventYear)
  const memberBoosterCooldown = memberDetail?.metrics && memberDetailYearScope !== "all"
    ? calculateHalloweenBoosterCooldown(memberDetail.metrics)
    : null
  const myBoosterCooldown = archive?.myEventMetrics && archiveYearLabel !== "ALL RECORDED YEARS"
    ? calculateHalloweenBoosterCooldown(archive.myEventMetrics)
    : null
  const comparisonOptions = (archive?.memberComparisons ?? []).filter(member => {
    const hasCurrentSnapshot = tab === "live" && Boolean(live?.leaderboard.some(snapshot => snapshot.playerId === member.playerId && snapshot.coverage === "captured"))
    return member.playerId !== archive?.myCollection?.playerId && (member.metrics !== null || hasCurrentSnapshot)
  })
  const selectedComparison = comparisonOptions.find(member => member.playerId === selectedComparePlayerId) ?? null
  const selectedLiveComparison = selectedComparison && tab === "live"
    ? live?.leaderboard.find(snapshot => snapshot.playerId === selectedComparison.playerId && snapshot.coverage === "captured") ?? null
    : null
  const comparisonMetricRows: Array<{ label: string; key: "totalHits" | "fhcsUsed" | "greenEggsUsed" | "energyCansUsed" | "dashboardBoostersUsed" | "boostersUsed" | "energyDrinkSixPacksUsed" | "alcoholSixPacksUsed" | "treatExchangeEnergyGained" | "successfulAttackEnergyUsed" | "successfulAttacks" | "revitalizeProcRate" | "revitalizeProcs" | "revitalizeAttacksReviewed" }> = [
    { label: "Halloween hits", key: "totalHits" },
    { label: "FHCs used", key: "fhcsUsed" },
    { label: "Green Easter Eggs used", key: "greenEggsUsed" },
    { label: "Energy cans used", key: "energyCansUsed" },
    { label: "Boosters used", key: "dashboardBoostersUsed" },
    { label: "Other booster items used", key: "boostersUsed" },
    { label: "Energy drink six-packs opened", key: "energyDrinkSixPacksUsed" },
    { label: "Alcohol six-packs opened", key: "alcoholSixPacksUsed" },
    { label: "Energy from treat exchanges", key: "treatExchangeEnergyGained" },
    { label: "Energy used in successful attacks", key: "successfulAttackEnergyUsed" },
    { label: "Successful attacks / hits", key: "successfulAttacks" },
    { label: "Revitalize proc rate", key: "revitalizeProcRate" },
    { label: "Revitalize procs", key: "revitalizeProcs" },
    { label: "Eligible attacks reviewed", key: "revitalizeAttacksReviewed" },
  ]
  const selectHalloweenYearScope = (value: string) => {
    setSelectedComparePlayerId("")
    setSelectedMember(null)
    setMemberDetail(null)
    if (value === "live") {
      setTab("live")
      return
    }
    autoCollectionYearRef.current = null
    setHistoricalYear(value)
    setTab("historical")
  }

  const comparisonValue = (metrics: HalloweenEventMetrics | null | undefined, hits: number | null | undefined, attackMetricsStatus: string | undefined, key: typeof comparisonMetricRows[number]["key"]) => {
    if (key === "dashboardBoostersUsed") {
      return metrics ? calculateHalloweenDashboardBoostersUsed(metrics).toLocaleString() : "—"
    }
    if (key === "revitalizeProcRate") {
      if (attackMetricsStatus !== "complete") return "—"
      return revitalizeProcRateLabel(metrics)
    }
    if ((key === "revitalizeProcs" || key === "revitalizeAttacksReviewed") && attackMetricsStatus !== "complete") return "—"
    const value = key === "totalHits" ? hits : metrics?.[key]
    return value === null || value === undefined ? "—" : Number(value).toLocaleString()
  }

  return (
    <main className="module-page halloween-module">
      <WorkspaceHeader brandSubtitle="HALLOWEEN INTELLIGENCE" onNavigate={onNavigate} />
      <section className="module-heading"><h1>Halloween</h1><p>Faction leaderboard and event history.</p></section>
      <section className="season-year-filter halloween-year-filter" aria-label="Halloween event year selection">
        <div><small>EVENT SCOPE</small><strong>{tab === "live" ? "Current event · " + eventYear : historicalYear === "all" ? "All recorded years" : "Event year " + historicalYear}</strong><span>{availableEventYearsBusy ? "Loading recorded years…" : availableEventYears.length + " archived years available"}</span></div>
        <label htmlFor="halloween-year-scope">Year
          <select id="halloween-year-scope" aria-label="Choose Halloween event year" value={tab === "live" ? "live" : historicalYear} onChange={event => selectHalloweenYearScope(event.target.value)}>
            <option value="live">Current · {eventYear}</option>
            <option value="all">All time</option>
            {availableEventYears.map(year => <option key={year} value={String(year)}>{year}</option>)}
          </select>
        </label>
      </section>
      <WorkspaceTabs
        ariaLabel="Halloween dashboard sections"
        className="halloween-tabs"
        items={[
          { key: "live", label: <><span>◉</span> Live / Current Year</> },
          { key: "historical", label: <><span>◷</span> Historical</> },
        ]}
        activeKey={tab}
        onChange={key => setTab(key as typeof tab)}
      />
      {(tab === "live" || (tab === "historical" && historicalCollectionYear !== null)) && (
              <section className="halloween-personal-window" aria-labelledby="halloween-personal-window-title">
                <div className="halloween-personal-window-copy">
                  <div className="halloween-status"><i /> YOUR PERSONAL EVENT WINDOW · {personalWindowYear ?? eventYear}</div>
                  <h2 id="halloween-personal-window-title">Your Trick or Treat event window</h2>
                  <p>{personalWindow?.requiresConfirmation
                    ? "Confirm the start time you used in Torn for this historical year. The same TCT clock time is applied to October 25 and the event's final day."
                    : personalWindow?.source === "torn_api"
                      ? "This future or active event window was detected from Torn's calendar and your personal calendar time. TCT is UTC."
                      : "No reliable personal start time is recorded for this year, so collection uses the complete nominal event window rather than guessing a start time."}</p>
                  {personalWindow?.configured && personalWindow.startAt && personalWindow.endAt ? (
                    <div className="halloween-personal-window-range">
                      <span><small>START</small><strong>{formatTctDateTime(personalWindow.startAt)} TCT</strong></span>
                      <span><small>END</small><strong>{formatTctDateTime(personalWindow.endAt)} TCT</strong></span>
                    </div>
                  ) : <div className="halloween-personal-window-unset">No personal time saved yet. Select your Torn event slot before contributing historical logs or receiving scheduled live snapshots.</div>}
                </div>
                {personalWindow?.requiresConfirmation && <div className="halloween-personal-window-control">
                  <label htmlFor="halloween-personal-start-time">Confirm this year's start time (TCT)</label>
                  <select id="halloween-personal-start-time" value={personalStartTime} onChange={event => setPersonalStartTime(event.target.value)} disabled={eventWindowBusy || eventWindowLocked}>
                    <option value="">Choose your time</option>
                    {halloweenStartTimeOptions.map(time => <option value={time} key={time}>{time}</option>)}
                  </select>
                  <button type="button" onClick={() => void savePersonalEventWindow()} disabled={eventWindowBusy || eventWindowLocked || !personalStartTime}>{eventWindowBusy ? "Saving…" : eventWindowLocked ? "Time locked after collection" : personalWindow.startTime ? "Update confirmed time" : "Confirm this year's time"}</button>
                  {eventWindowLocked && <small className="halloween-slot-hint">Locked because collection or snapshot capture has started. This protects existing records from being assigned to a different window.</small>}
                  {eventWindowError && <p className="historical-key-error" role="alert">{eventWindowError}</p>}
                  {eventWindowNotice && <p className="historical-key-message" role="status">{eventWindowNotice}</p>}
                </div>}
              </section>
      )}
          {archive?.myEventMetrics && <section className="halloween-panel halloween-event-metrics halloween-personal-event-metrics">
            <div className="halloween-status"><i /> LIVE HALLOWEEN STATS · {archiveYearLabel}</div>
            <h3>Live Halloween Stats</h3>
            <p>These stats use your own completed event-window logs and detailed attack records. They are separate from the faction-wide totals below.</p>
            <div className="halloween-live-total-attacks-card">
              <div className="halloween-live-stat-card-heading">TOTAL ATTACKS</div>
              <div className="halloween-live-total-attacks-grid">
                <div><small>SUCCESSFUL ATTACKS</small><strong>{attackOutcomesReady ? archive.myEventMetrics.successfulAttacks.toLocaleString() : "—"}</strong></div>
                <div><small>SUCCESSFUL ATTACKS WITH TREATS</small><strong>{attackOutcomesReady ? archive.myEventMetrics.successfulAttacksWithTreats.toLocaleString() : "—"}</strong></div>
                <div><small>LOST / STALEMATED ATTACKS</small><strong>{attackOutcomesReady ? archive.myEventMetrics.lostStalematedAttacks.toLocaleString() : "—"}</strong></div>
              </div>
              {!attackOutcomesReady && <p className="halloween-live-stat-note">{archive.myCollection?.attackOutcomesStatus === "refresh_required" ? "Refresh your detailed attack collection to populate the outcome totals and zero-treat bucket." : "Detailed attack outcome collection is incomplete."}</p>}
            </div>
            <div className="halloween-live-revitalize-card">
              <div><small>REVITALIZE PROC RATE</small><strong>{archive.myCollection?.attackMetricsStatus === "complete" ? revitalizeProcRateLabel(archive.myEventMetrics) : "—"}</strong></div>
              <span>{archive.myCollection?.attackMetricsStatus === "complete" ? archive.myEventMetrics.revitalizeProcs.toLocaleString() + " procs / " + archive.myEventMetrics.revitalizeSuccessfulAttacks.toLocaleString() + " successful attacks" : "Detailed attack effects are incomplete"}</span>
            </div>
            <section className="halloween-live-histogram-card">
              <div className="halloween-live-stat-card-heading">TREATS PER SUCCESSFUL ATTACK</div>
              <p>Number of successful attacks that awarded each treat amount, including attacks that received zero treats.</p>
              {attackOutcomesReady ? <div className="halloween-live-histogram">
                {treatHistogramRows.map(row => <div className="halloween-live-histogram-row" key={row.treats}>
                  <span>{row.treats} {row.treats === 1 ? "treat" : "treats"}</span>
                  <div className="halloween-live-histogram-track"><i style={{ width: (row.count / maxTreatHistogramCount * 100) + "%" }} /></div>
                  <strong>{row.count.toLocaleString()}</strong>
                </div>)}
                {!treatHistogramRows.length && <span className="historical-key-muted">No treat-award distribution is available for this event window.</span>}
              </div> : <p className="halloween-live-stat-note">The histogram will appear after detailed attack outcomes are refreshed.</p>}
            </section>
            <section className="halloween-live-perk-cards">
              <div className="halloween-live-perk-card">
                <div className="halloween-live-stat-card-heading">TREAT MULTIPLIER PERKS</div>
                <p>Standard player attacks start at one base treat. Each unlocked multiplier rolls independently, and successful bonuses stack multiplicatively. Effective rates use classifiable treat-awarding attacks as the opportunity count; Cat in Hell jackpots and unknown-base awards are excluded.</p>
                <div className="halloween-live-perk-grid">
                  <div><small>DOUBLER · 20% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.doublerProcs, treatMultiplierOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.doublerProcs, treatMultiplierOpportunities, "eligible treat awards")}</span></div>
                  <div><small>TRIPLER · 10% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.triplerProcs, treatMultiplierOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.triplerProcs, treatMultiplierOpportunities, "eligible treat awards")}</span></div>
                  <div><small>QUADRUPLER · 5% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.quadruplerProcs, treatMultiplierOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.quadruplerProcs, treatMultiplierOpportunities, "eligible treat awards")}</span></div>
                  <div><small>QUINTUPLER · 1% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.quintuplerProcs, treatMultiplierOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.quintuplerProcs, treatMultiplierOpportunities, "eligible treat awards")}</span></div>
                </div>
                {archive.myEventMetrics.catInHellJackpots > 0 && <p className="halloween-live-stat-note">{archive.myEventMetrics.catInHellJackpots.toLocaleString()} Cat in Hell jackpot(s) awarded 1,000 treats each. They appear in the histogram and are excluded from multiplier proc counts.</p>}
                {archive.myEventMetrics.unclassifiedTreatAwards > 0 && <p className="halloween-live-stat-note">{archive.myEventMetrics.unclassifiedTreatAwards.toLocaleString()} treat awards had unknown or nonstandard base amounts and are excluded from these proc totals.</p>}
              </div>
              <div className="halloween-live-perk-card">
                <div className="halloween-live-stat-card-heading">BASKET EXCHANGE PERKS</div>
                <p>Effective rates use upgraded reward items divided by all recorded eligible consumable items returned by basket exchanges.</p>
                <div className="halloween-live-perk-grid halloween-live-exchange-grid">
                  <div><small>MULTIPACK · 2% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.multipackProcs, basketExchangeOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.multipackProcs, basketExchangeOpportunities, "eligible exchange items")}</span></div>
                  <div><small>DEAL WITH THE DEVIL · 3% BASE CHANCE</small><strong>{halloweenEffectiveProcRateLabel(archive.myEventMetrics.dealWithDevilProcs, basketExchangeOpportunities)}</strong><span>{halloweenEffectiveProcRateDetail(archive.myEventMetrics.dealWithDevilProcs, basketExchangeOpportunities, "eligible exchange items")}</span></div>
                </div>
              </div>
            </section>
            {exchangeMarketValue && <section className="halloween-live-market-card">
              <div className="halloween-live-stat-card-heading">ESTIMATED EXCHANGE PROFIT</div>
              <div className="halloween-live-market-total">
                <strong>{exchangeMarketValue.estimatedGrossValue === null
                  ? "—"
                  : (exchangeMarketValue.status === "partial" ? "At least ≈ " : "≈ ") + formatHalloweenMarketMoney(exchangeMarketValue.estimatedGrossValue)}</strong>
                <span>{exchangeMarketValue.pricedItemCount.toLocaleString()} of {exchangeMarketValue.itemCount.toLocaleString()} reward item types priced</span>
              </div>
              <p className="halloween-live-stat-note">
                {exchangeMarketValue.status === "empty"
                  ? "No basket reward items were recorded for this event range."
                  : exchangeMarketValue.status === "unavailable"
                    ? "No usable Torn item-market average prices are available yet."
                    : exchangeMarketValue.status === "partial"
                      ? exchangeMarketValue.unpricedItemCount.toLocaleString() + " reward item type(s) have no usable market average and are excluded from this subtotal."
                      : exchangeMarketValue.status === "stale"
                        ? "One or more market snapshots are more than two hours old. Treat this value as a dated estimate."
                        : "Values use Torn's globally cached item-market average prices."}
              </p>
              {exchangeMarketValue.items.length > 0 && <div className="halloween-live-market-items">
                {exchangeMarketValue.items.map(item => <div className="halloween-live-market-item" key={item.itemId}>
                  <div>
                    <strong>{item.itemName}</strong>
                    <small>{item.quantity.toLocaleString()} × {item.unitPrice === null ? "No market average" : formatHalloweenMarketMoney(item.unitPrice)}{item.stale ? " · stale snapshot" : ""}</small>
                  </div>
                  <strong>{item.estimatedValue === null ? "—" : formatHalloweenMarketMoney(item.estimatedValue)}</strong>
                </div>)}
              </div>}
              {exchangeMarketValue.snapshotAt !== null && <p className="halloween-live-stat-note">Oldest priced-item market snapshot: {formatHalloweenMarketTimestamp(exchangeMarketValue.snapshotAt)}.</p>}
              <p className="halloween-live-stat-note">Gross reward value only. This does not subtract the treats spent, listing fees, or other transaction costs.</p>
            </section>}
            {myBoosterCooldown && <div className="coverage-grid">
              <div><small>YOUR FHCs USED · 6H EACH</small><strong>{myBoosterCooldown.fhcsUsed}</strong><span>{myBoosterCooldown.fhcHours}h of booster cooldown</span></div>
              <div><small>YOUR GREEN EGGS USED · 6H EACH</small><strong>{myBoosterCooldown.greenEggsUsed}</strong><span>{myBoosterCooldown.greenEggHours}h of booster cooldown</span></div>
              <div><small>YOUR ENERGY CANS USED · 2H EACH</small><strong>{myBoosterCooldown.energyCansUsed}</strong><span>{myBoosterCooldown.energyCanHours}h of booster cooldown</span></div>
              <div><small>YOUR TOTAL ITEM COOLDOWN</small><strong>{myBoosterCooldown.totalHours}h</strong><span>Combined cooldown added by your logged item uses</span></div>
              <div><small>PRACTICAL FHC TARGET</small><strong>{myBoosterCooldown.practicalFhcTarget}</strong><span>After your logged Green Eggs and Energy Cans, with one extra 6h timing margin</span></div>
              <div><small>THEORETICAL FHC MAXIMUM</small><strong>{myBoosterCooldown.theoreticalMaxFhcs}</strong><span>FHC-only: no Energy Cans or Green Easter Eggs; less than {myBoosterCooldown.theoreticalFhcCooldownLimitHours}h cooldown</span></div>
              <div><small>THEORETICAL ENERGY CAN MAXIMUM</small><strong>{myBoosterCooldown.theoreticalMaxEnergyCans}</strong><span>Can-only: no FHCs or Green Easter Eggs; less than {myBoosterCooldown.theoreticalEnergyCanCooldownLimitHours}h cooldown</span></div>
              <div><small>STRICT COOLDOWN LIMIT</small><strong>&lt; {myBoosterCooldown.theoreticalCooldownLimitHours}h</strong><span>{myBoosterCooldown.eventWindowHours}h event + 48h pre-use timer + {myBoosterCooldown.fhcsUsed > 0 || myBoosterCooldown.greenEggsUsed > 0 || myBoosterCooldown.energyCansUsed === 0 ? 6 : 2}h final-item overfill</span></div>
              <div><small>BUFFER TO THEORETICAL LIMIT</small><strong>{myBoosterCooldown.timingBufferHours}h</strong><span>{myBoosterCooldown.withinTheoreticalLimit ? "Remaining timing margin" : myBoosterCooldown.totalHours === myBoosterCooldown.theoreticalCooldownLimitHours ? "At the strict cooldown boundary" : "Beyond the strict cooldown boundary"}</span></div>
              <div><small>EVENT WINDOW COOLDOWN</small><strong>{myBoosterCooldown.usableHours}h / {myBoosterCooldown.eventWindowHours}h</strong><span>Maximum cooldown that can decay during the event</span></div>
              <div><small>MINIMUM AFTER-EVENT CARRYOVER</small><strong>{myBoosterCooldown.excessHours}h</strong><span>At least this much remains beyond 168h; exact timer depends on item-use times</span></div>
              <div><small>EVENT TIME UNCOVERED</small><strong>{myBoosterCooldown.uncoveredHours}h</strong><span>Event duration not covered by the total logged cooldown</span></div>
              <div><small>THEORETICAL LIMIT STATUS</small><strong>{myBoosterCooldown.withinTheoreticalLimit ? "WITHIN LIMIT" : "OVER LIMIT"}</strong><span>{myBoosterCooldown.hoursBeyondTheoreticalLimit}h beyond the strict cooldown boundary</span></div>
            </div>}
            {myBoosterCooldown && <p>The 48h threshold is checked immediately before each item use. Your practical FHC target of {myBoosterCooldown.practicalFhcTarget} accounts for {myBoosterCooldown.greenEggsUsed} Green Eggs and {myBoosterCooldown.energyCansUsed} Energy Cans already used, while keeping one extra 6h FHC of timing margin. The independent theoretical maximum is {myBoosterCooldown.theoreticalMaxFhcs} FHCs if no Energy Cans or Green Easter Eggs were used. Alternatively, an Energy-Can-only run could use up to {myBoosterCooldown.theoreticalMaxEnergyCans} cans, with no FHCs or Green Easter Eggs. Those are separate all-in scenarios, not additive. Hours above the 168h event length are carryover, and exact timer behavior depends on item-use timestamps.</p>}
          </section>}
          {archive?.myCollection?.coverage === "complete" && !archive.myEventMetrics && <p className="historical-key-muted">Your personal item-use metrics are still being prepared. The faction totals below are separate.</p>}
          {archiveYearLabel === "ALL RECORDED YEARS" && archive?.myEventMetrics && <section className="halloween-panel halloween-event-metrics halloween-personal-event-metrics">
            <div className="halloween-status"><i /> YOUR PERSONAL EVENT-ITEM TOTALS · ALL YEARS</div>
            <h3>Your recorded Halloween item use across all event years</h3>
            <p>Totals combine your completed personal event-log collections for these years: {archive.myCollection?.completedEventYears?.join(", ") || "None"}. Cooldown estimates remain per event year because separate events must not be treated as one continuous event window.</p>
            <div className="coverage-grid">
              <div><small>FHCs USED</small><strong>{archive.myEventMetrics.fhcsUsed.toLocaleString()}</strong><span>Across completed recorded event years</span></div>
              <div><small>GREEN EGGS USED</small><strong>{archive.myEventMetrics.greenEggsUsed.toLocaleString()}</strong><span>Across completed recorded event years</span></div>
              <div><small>ENERGY CANS USED</small><strong>{archive.myEventMetrics.energyCansUsed.toLocaleString()}</strong><span>Across completed recorded event years</span></div>
              <div><small>BOOSTERS USED</small><strong>{calculateHalloweenDashboardBoostersUsed(archive.myEventMetrics).toLocaleString()}</strong><span>Energy Cans + FHCs + Green Easter Eggs across completed event years</span></div>
              <div><small>OTHER BOOSTER ITEMS USED</small><strong>{archive.myEventMetrics.boostersUsed.toLocaleString()}</strong><span>Excluded from the dashboard Boosters total</span></div>
              <div><small>ENERGY FROM TREAT EXCHANGES</small><strong>{archive.myEventMetrics.treatExchangeEnergyGained.toLocaleString()}</strong><span>Across completed recorded event years</span></div>
              <div><small>SUCCESSFUL ATTACKS</small><strong>{archive.myEventMetrics.successfulAttacks.toLocaleString()}</strong><span>Across completed recorded event years</span></div>
              <div><small>REVITALIZE PROCS</small><strong>{archive.myCollection?.attackMetricsStatus === "complete" ? archive.myEventMetrics.revitalizeProcs.toLocaleString() : "—"}</strong><span>{archive.myCollection?.attackMetricsStatus === "complete" ? archive.myEventMetrics.revitalizeSuccessfulAttacks.toLocaleString() + " successful attacks / hits" : "Detailed attacks incomplete for at least one completed event year"}</span></div>
              <div><small>REVITALIZE PROC RATE</small><strong>{archive.myCollection?.attackMetricsStatus === "complete" ? revitalizeProcRateLabel(archive.myEventMetrics) : "—"}</strong><span>Successful Revitalize procs ÷ successful attacks / hits</span></div>
            </div>
          </section>}
          {archive?.eventTotals && <section className="halloween-panel halloween-event-metrics">
            <div className="halloween-status historical"><i /> FACTION-WIDE EVENT TOTALS · {archiveYearLabel}</div>
            <h3>Combined items and energy activity</h3>
            <p>Combined totals from {archive.eventTotals.coveredMembers} faction members with completed personal event-log collections. Dashboard Boosters include only Energy Cans, faction FHCs, and Green Easter Eggs. Other booster items and Alcohol items stay separate. An opened Energy Drink six-pack contributes its six individual cans; unopened six-packs are not included in Boosters.</p>
            <div className="coverage-grid">
              <div><small>BOOSTERS RECEIVED</small><strong>{eventMetric(calculateHalloweenDashboardBoostersReceived(archive.eventTotals))}</strong><span>{eventMetricsReady ? eventMetric(calculateHalloweenDashboardBoostersUsed(archive.eventTotals)) + " used" : "Used: —"}</span></div>
              <div><small>OTHER BOOSTER ITEMS RECEIVED</small><strong>{eventMetric(archive.eventTotals.boosters)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.boostersUsed) + " used · excluded from Boosters" : "Used: —"}</span></div>
              <div><small>ENERGY CANS RECEIVED / OPENED</small><strong>{eventMetric(archive.eventTotals.energyCans)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.energyCansUsed) + " cans used · opened energy packs add 6" : "Used: —"}</span></div>
              <div><small>SIX-PACKS OF ENERGY DRINK</small><strong>{eventMetric(archive.eventTotals.energyDrinkSixPacks)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.energyDrinkSixPacksUsed) + " opened" : "Opened: —"}</span></div>
              <div><small>SIX-PACKS OF ALCOHOL</small><strong>{eventMetric(archive.eventTotals.alcoholSixPacks)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.alcoholSixPacksUsed) + " opened · separate from energy cans" : "Opened: —"}</span></div>
              <div><small>FACTION FHCs RECEIVED</small><strong>{eventMetric(archive.eventTotals.fhcs)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.fhcsUsed) + " used across all covered members" : "Used: —"}</span></div>
              <div><small>GREEN EASTER EGGS</small><strong>{eventMetric(archive.eventTotals.greenEggs)}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.greenEggsUsed) + " used" : "Used: —"}</span></div>
              <div><small>ENERGY FROM TREAT EXCHANGES</small><strong>{eventMetricsReady ? eventMetric(archive.eventTotals.treatExchangeEnergyGained) : "—"}</strong><span>Energy restored by Halloween basket rewards</span></div>
              <div><small>ENERGY USED IN SUCCESSFUL ATTACKS</small><strong>{eventMetricsReady ? eventMetric(archive.eventTotals.successfulAttackEnergyUsed) : "—"}</strong><span>{eventMetricsReady ? eventMetric(archive.eventTotals.successfulAttacks) + " successful attacks" : "Awaiting completed event logs"}</span></div>
              <div><small>REVITALIZE PROC RATE</small><strong>{revitalizeMetricsReady ? revitalizeProcRateLabel(archive.eventTotals) : "—"}</strong><span>{revitalizeMetricsReady ? eventMetric(archive.eventTotals.revitalizeProcs) + " successful procs / " + eventMetric(archive.eventTotals.revitalizeSuccessfulAttacks) + " successful attacks or hits" : "Awaiting detailed attack collection"}</span></div>
              <div><small>SUCCESSFUL REVITALIZE PROCS</small><strong>{revitalizeMetricsReady ? eventMetric(archive.eventTotals.revitalizeProcs) : "—"}</strong><span>{revitalizeMetricsReady ? eventMetric(archive.eventTotals.revitalizeSuccessfulAttacks) + " successful attacks or hits in the same covered group" : "Awaiting detailed attack collection"}</span></div>
            </div>
            {!eventMetricsReady && <p className="historical-key-muted">Item and event-energy totals appear after at least one faction member completes historical event-log collection. Uncollected members are not counted as zero.</p>}
            {eventMetricsReady && !revitalizeMetricsReady && <p className="historical-key-muted">Revitalize chance and proc totals are separate from event logs. They appear when detailed attack collection completes. Custom keys need User → Attacks access.</p>}
            {revitalizeMetricsReady && <p className="historical-key-muted">Detailed attack coverage: {archive.eventTotals.revitalizeCoveredMemberYears ?? archive.eventTotals.revitalizeCoveredMembers} of {archive.eventTotals.coveredMemberYears ?? archive.eventTotals.coveredMembers} completed member-event collections. Proc rate is calculated as successful Revitalize procs divided by successful attack / hit log counts for that same covered group.</p>}
          </section>}
          
      <section className="halloween-panel halloween-member-comparison">
        <div className="halloween-status historical"><i /> OPTIONAL MEMBER COMPARISON · {archiveYearLabel}</div>
        <h2>Compare event data with another member</h2>
        <p>Choose another member with recorded data for this event scope. Live comparisons include saved current-year treats and upgrades where snapshots exist; event-log and attack metrics are compared only where coverage is available. Missing data is not treated as zero.</p>
        <label className="halloween-comparison-select" htmlFor="halloween-compare-member">Compare against
          <select id="halloween-compare-member" value={selectedComparePlayerId} onChange={event => setSelectedComparePlayerId(event.target.value)} disabled={!comparisonOptions.length}>
            <option value="">No comparison selected</option>
            {comparisonOptions.map(member => {
              const hasCurrentSnapshot = tab === "live" && Boolean(live?.leaderboard.some(snapshot => snapshot.playerId === member.playerId && snapshot.coverage === "captured"))
              return <option key={member.playerId} value={member.playerId}>{member.playerName} · #{member.playerId}{member.completedEventYears?.length ? " · " + member.completedEventYears.join(", ") : ""}{hasCurrentSnapshot ? " · Live snapshot" : ""}</option>
            })}
          </select>
        </label>
        {selectedComparison ? <div className="historical-leaderboard halloween-comparison-table">
          <table><thead><tr><th>EVENT METRIC</th><th>YOU</th><th>{selectedComparison.playerName}</th></tr></thead><tbody>
            {tab === "live" && <>
              <tr><td>Current treats (latest live snapshot)</td><td>{live?.mySnapshot?.currentTreats?.toLocaleString() ?? "—"}</td><td>{selectedLiveComparison?.currentTreats?.toLocaleString() ?? "—"}</td></tr>
              <tr><td>Total treats (latest live snapshot)</td><td>{live?.mySnapshot?.totalTreats?.toLocaleString() ?? "—"}</td><td>{selectedLiveComparison?.totalTreats?.toLocaleString() ?? "—"}</td></tr>
              <tr><td>Upgrades unlocked (latest live snapshot)</td><td>{live?.mySnapshot?.upgradesUnlocked?.toLocaleString() ?? "—"}</td><td>{selectedLiveComparison?.upgradesUnlocked?.toLocaleString() ?? "—"}</td></tr>
            </>}
            {comparisonMetricRows.map(row => <tr key={row.key}>
              <td>{row.label}</td>
              <td>{comparisonValue(archive?.myEventMetrics, archive?.myCollection?.totalHits, archive?.myCollection?.attackMetricsStatus, row.key)}</td>
              <td>{comparisonValue(selectedComparison.metrics, selectedComparison.totalHits, selectedComparison.attackMetricsStatus, row.key)}</td>
            </tr>)}
          </tbody></table>
          <p className="historical-key-muted">Comparison member coverage: {selectedComparison.coverage}. Completed event years: {selectedComparison.completedEventYears?.join(", ") || "Not available"}.</p>
        </div> : <p className="historical-key-muted">{comparisonOptions.length ? "Select a member to compare their available event metrics with yours." : "No other member currently has completed event metrics available for this scope."}</p>}
      </section>
      {tab === "live" ? (
        <section className="halloween-panel">
          <div className="halloween-status"><i /> {personalEventPhase} · {eventYear}</div>
          <h2>Live event intelligence</h2>
          <p>The current-year leaderboard uses each member's own saved portal key. Detailed logs and hit history use that same key when its User → Log and User → Attacks selections allow access.</p>
          <div className="historical-collection-toolbar">
            <div><small>FACTION LIVE LEADERBOARD</small><strong>{live?.leaderboard.length ?? 0} member accounts</strong></div>
            <div className="live-toolbar-actions">
              {canCapturePersonalSnapshot && <button type="button" onClick={() => void captureLiveSnapshot()} disabled={liveCaptureBusy}>{liveCaptureBusy ? "Capturing…" : "Capture my snapshot"}</button>}
              <button type="button" onClick={() => void loadLive()} disabled={liveBusy}>{liveBusy ? "Refreshing…" : "Refresh live board ↻"}</button>
            </div>
          </div>
          {liveError && <p className="historical-key-error" role="alert">{liveError}</p>}
          {archiveError && <p className="historical-key-error" role="alert">{archiveError}</p>}
          {archiveBusy && <p className="historical-key-muted">Loading current-year event metrics…</p>}
          {collectMessage && <p className="historical-key-message" role="status">{collectMessage}</p>}
          {liveBusy && !live ? <p className="historical-key-muted">Loading live faction snapshots…</p> : live ? <>
            {live.mySnapshot?.capturedAt ? <div className="coverage-grid">
              <div><small>MY CURRENT TREATS</small><strong>{live.mySnapshot.currentTreats?.toLocaleString() ?? "—"}</strong><span>Latest saved current count</span></div>
              <div><small>MY TOTAL TREATS</small><strong>{live.mySnapshot.totalTreats?.toLocaleString() ?? "—"}</strong><span>Latest saved event total</span></div>
              <div><small>UPGRADES UNLOCKED</small><strong>{live.mySnapshot.upgradesUnlocked ?? "—"}</strong><span>{live.mySnapshot.capturedAt ? "Captured " + new Date(live.mySnapshot.capturedAt).toLocaleString() : "No snapshot timestamp"}</span></div>
            </div> : <div className="historical-empty"><strong>Your live snapshot has not been collected.</strong><span>Live snapshots use your own saved faction login key. Missing data remains unavailable, not zero.</span></div>}
            <div className="historical-leaderboard halloween-live-leaderboard" tabIndex={0} role="region" aria-label="Halloween live leaderboard. Scroll horizontally to view all columns.">
              <div className="halloween-table-scroll-controls" role="group" aria-label="Live leaderboard horizontal scrolling">
                <span>Scroll table</span>
                <button type="button" aria-label="Scroll live leaderboard left" onClick={event => event.currentTarget.parentElement?.parentElement?.scrollBy({ left: -360, behavior: "smooth" })}>←</button>
                <button type="button" aria-label="Scroll live leaderboard right" onClick={event => event.currentTarget.parentElement?.parentElement?.scrollBy({ left: 360, behavior: "smooth" })}>→</button>
              </div>
              {live.leaderboard.length ? <table><thead><tr><th>RANK</th><th>MEMBER</th><th>CURRENT TREATS</th><th>TOTAL TREATS</th><th>UPGRADES</th><th>COVERAGE</th></tr></thead><tbody>
                {live.leaderboard.map((member, index) => <tr key={member.playerId}>
                  <td>{member.totalTreats === null ? "—" : index + 1}</td>
                  <td>{member.playerName}<small>#{member.playerId} · {member.startTime ? "Event slot " + member.startTime + " TCT" : "Event slot not set"} · {member.snapshotKind ?? "no snapshot"} · {member.sourceTimestamp == null ? "source time unavailable" : "Torn " + new Date(member.sourceTimestamp * 1000).toLocaleString()}</small></td>
                  <td>{member.currentTreats === null ? "—" : member.currentTreats.toLocaleString()}</td>
                  <td>{member.totalTreats === null ? "—" : member.totalTreats.toLocaleString()}</td>
                  <td>{member.upgradesUnlocked === null ? "—" : member.upgradesUnlocked}</td>
                  <td><span className={"coverage-pill " + (member.coverage === "captured" ? "complete" : "not_collected")}>{member.coverage === "captured" ? "Captured" : "Not collected"}</span></td>
                </tr>)}
              </tbody></table> : <div className="historical-empty"><strong>No live snapshots have been collected yet.</strong><span>Opening, periodic and closing collection is controlled by the event's live-collection setting.</span></div>}
            </div>
            <p className="historical-key-muted">{live.event.liveCollectionEnabled ? "Scheduled live collection is enabled for this event." : "Scheduled live collection is currently disabled for this event."} {personalWindow?.configured && personalWindow.startAt && personalWindow.endAt ? "Your event window: " + formatTctDateTime(personalWindow.startAt) + " to " + formatTctDateTime(personalWindow.endAt) + " TCT." : "Set your personal TCT time above to enable a member-specific event window."}</p>
          </> : !liveBusy ? <div className="historical-empty"><strong>Live snapshots are unavailable.</strong><span>Refresh to check the current faction leaderboard.</span></div> : null}
        </section>
      ) : (
        <section className="halloween-panel">
          <div className="halloween-status historical"><i /> FACTION ARCHIVE · {archiveYearLabel}</div>
          <h2>Historical event records</h2>
          <p>Browse the combined archive or narrow it to one recorded Halloween event year. All-time totals combine completed member-year collections, with coverage shown separately where records are partial or unavailable.</p>
          {historicalKeyStatus && !historicalKeyConnected && (
            <div className="historical-key-muted" role="status">
              Halloween historical collection is not connected. Your optional historical collection permission is managed centrally, and the portal automatically validates your member key and queues eligible event years when enabled.
              <button type="button" className="settings-link-button" onClick={() => onNavigate("/setup")}>Review privacy & data preferences →</button>
            </div>
          )}
          <div className="historical-collection-toolbar"><div><small>FACTION HISTORICAL LEADERBOARD</small><strong>{archive?.leaderboard.length ?? 0} member accounts in the archive</strong></div><button type="button" onClick={() => { void loadArchive(); void loadHistoricalKeyStatus() }} disabled={archiveBusy}>{archiveBusy ? "Refreshing…" : "Refresh archive ↻"}</button></div>
          {archiveError && <p className="historical-key-error" role="alert">{archiveError}</p>}
          {collectMessage && <p className="historical-key-message" role="status">{collectMessage}</p>}
          {historicalKeyConnected && <div className="historical-collect-banner"><div><strong>{historicalYear === "all" ? "Contribute or refresh " + (historicalCollectionYear ?? "Halloween") + " event stats" : "Contribute or refresh Halloween event stats"}</strong><span>{historicalYear === "all" ? "All-time view automatically targets the newest configured event year. Choose a different year in Display to collect another event." : "Collection follows your saved personal window, from your selected October 25 start time through November 1 at the same TCT time."} Detailed attacks provide outcome totals, the zero-treat histogram bucket, and Revitalize finishing-hit effects.</span></div><button type="button" onClick={startHistoricalCollection} disabled={collectBusy || historicalCollectionYear === null || archive?.myCollection?.coverage === "collecting" || archive?.myCollection?.attackMetricsStatus === "queued" || archive?.myCollection?.attackMetricsStatus === "running" || !personalWindow?.configured || personalWindowYear !== historicalCollectionYear}>{collectBusy ? "Queueing…" : archive?.myCollection?.coverage === "collecting" || archive?.myCollection?.attackMetricsStatus === "queued" || archive?.myCollection?.attackMetricsStatus === "running" ? "Collection running…" : !historicalCollectionYear ? "No configured event year" : (!personalWindow?.configured || personalWindowYear !== historicalCollectionYear) ? "Set this event year's time above" : "Collect / refresh " + historicalCollectionYear + " history"}</button></div>}
          <div className="historical-leaderboard halloween-archive-leaderboard" tabIndex={0} role="region" aria-label="Halloween historical leaderboard. Scroll horizontally to view all columns.">
            <div className="halloween-table-scroll-controls" role="group" aria-label="Leaderboard horizontal scrolling">
              <span>Scroll table</span>
              <button type="button" aria-label="Scroll leaderboard left" onClick={event => event.currentTarget.parentElement?.parentElement?.scrollBy({ left: -360, behavior: "smooth" })}>←</button>
              <button type="button" aria-label="Scroll leaderboard right" onClick={event => event.currentTarget.parentElement?.parentElement?.scrollBy({ left: 360, behavior: "smooth" })}>→</button>
            </div>
            {!archive && archiveBusy ? <p className="historical-key-muted">Loading faction archive…</p> : archive?.leaderboard.length ? <table><thead><tr><th>RANK</th><th>MEMBER</th><th>TOTAL HITS</th><th>LOGS</th><th>COVERAGE</th></tr></thead><tbody>
              {archive.leaderboard.map((member, index) => <tr key={member.playerId} className={selectedMember?.playerId === member.playerId ? "selected" : ""}>
                <td>{member.totalHits === null ? "—" : index + 1}</td>
                <td><button type="button" className="historical-member-link" onClick={() => void loadMemberDetail({ playerId: member.playerId, playerName: member.playerName })}>{member.playerName}<small>#{member.playerId} · {member.startTime ? "Event slot " + member.startTime + " TCT" : "Event slot not set"}</small></button></td>
                <td>{member.totalHits === null ? "—" : member.totalHits.toLocaleString()}</td>
                <td>{member.coverage === "complete" || member.coverage === "collecting" || member.coverage === "partial" ? member.logsCollected.toLocaleString() : "—"}</td>
                <td><span className={"coverage-pill " + member.coverage}>{coverageLabel(member.coverage)}</span></td>
              </tr>)}
            </tbody></table> : <div className="historical-empty"><strong>No member event logs have been contributed yet.</strong><span>Members can enable collection with their saved portal key when the required User → Log and User → Attacks selections are available. Until then, the leaderboard reports coverage as unavailable rather than assigning zero hits.</span></div>}
          </div>
          {selectedMember && <section className="historical-member-detail">
            <div className="historical-detail-heading"><div><small>MEMBER EVENT PROFILE</small><strong>{selectedMember.playerName} <span>#{selectedMember.playerId}</span></strong></div><button type="button" onClick={() => { setSelectedMember(null); setMemberDetail(null) }}>Close</button></div>
            {memberDetailBusy ? <p className="historical-key-muted">Loading member history…</p> : memberDetail ? <>
              <div className="historical-detail-metrics"><div><small>COLLECTION STATUS</small><strong>{coverageLabel(memberDetail.collection.coverage)}</strong></div><div><small>DAILY HIT DAYS</small><strong>{memberDetail.dailyActivity.filter(day => Number(day.totalHits) > 0).length}</strong></div><div><small>EVENT LOGS</small><strong>{memberDetail.logs.length.toLocaleString()}</strong></div></div>
              {memberBoosterCooldown ? (
                <section className="historical-booster-cooldown" aria-label="Personal booster cooldown calculation">
                  <div className="halloween-status historical"><i /> PERSONAL BOOSTER COOLDOWN</div>
                  <h3>Cooldown from items used in this event window</h3>
                  <div className="historical-detail-cooldown-grid">
                    <div><small>FEATHERY HOTEL COUPONS · 6H EACH</small><strong>{memberBoosterCooldown.fhcsUsed} used · {memberBoosterCooldown.fhcHours}h</strong></div>
                    <div><small>GREEN EASTER EGGS · 6H EACH</small><strong>{memberBoosterCooldown.greenEggsUsed} used · {memberBoosterCooldown.greenEggHours}h</strong></div>
                    <div><small>ENERGY CANS · 2H EACH</small><strong>{memberBoosterCooldown.energyCansUsed} used · {memberBoosterCooldown.energyCanHours}h</strong></div>
                    <div><small>TOTAL ITEM COOLDOWN</small><strong>{memberBoosterCooldown.totalHours}h</strong></div>
                    <div><small>PRACTICAL FHC TARGET</small><strong>{memberBoosterCooldown.practicalFhcTarget}</strong><span>After other logged items, with one 6h timing margin</span></div>
                    <div><small>THEORETICAL FHC MAX</small><strong>{memberBoosterCooldown.theoreticalMaxFhcs}</strong><span>No Energy Cans or Green Easter Eggs; less than {memberBoosterCooldown.theoreticalFhcCooldownLimitHours}h cooldown</span></div>
                    <div><small>THEORETICAL ENERGY CAN MAX</small><strong>{memberBoosterCooldown.theoreticalMaxEnergyCans}</strong><span>No FHCs or Green Easter Eggs; less than {memberBoosterCooldown.theoreticalEnergyCanCooldownLimitHours}h cooldown</span></div>
                    <div><small>STRICT COOLDOWN LIMIT</small><strong>&lt; {memberBoosterCooldown.theoreticalCooldownLimitHours}h</strong></div>
                    <div><small>BUFFER TO THEORETICAL LIMIT</small><strong>{memberBoosterCooldown.timingBufferHours}h</strong></div>
                    <div><small>COOLDOWN IN EVENT WINDOW</small><strong>{memberBoosterCooldown.usableHours}h / {memberBoosterCooldown.eventWindowHours}h</strong></div>
                    <div><small>MINIMUM AFTER-EVENT CARRYOVER</small><strong>{memberBoosterCooldown.excessHours}h</strong></div>
                    <div><small>EVENT TIME UNCOVERED</small><strong>{memberBoosterCooldown.uncoveredHours}h</strong></div>
                    <div><small>THEORETICAL LIMIT STATUS</small><strong>{memberBoosterCooldown.withinTheoreticalLimit ? "WITHIN LIMIT" : "OVER LIMIT"}</strong></div>
                  </div>
                  <p>Event opening cooldown is 0h. The 48h threshold is checked immediately before each item use. The FHC-only theoretical maximum assumes no Energy Cans or Green Easter Eggs; the Energy-Can-only maximum assumes no FHCs or Green Easter Eggs and uses the 2h final-can overfill. The practical FHC target accounts for this member’s logged Green Eggs and Energy Cans, then leaves one extra 6h FHC of timing margin. Carryover is a minimum based on total item hours; the exact ending timer depends on each item-use timestamp. Counts come from this member’s completed event-window item-use logs.</p>
                </section>
              ) : <p className="historical-key-muted">Booster cooldown totals appear when this member’s event-log collection is complete for an individual event year.</p>}
              <div className="historical-daily-activity"><h3>Daily hit history</h3>{memberDetail.dailyActivity.length ? memberDetail.dailyActivity.map(day => <div className="historical-day-row" key={String(day.eventYear ?? historicalYear) + "-" + day.eventDay}><span>{historicalYear === "all" && day.eventYear ? day.eventYear + " · " : ""}{day.eventDay}</span><div><i style={{ width: ((Number(day.totalHits || 0) / maxDailyHits) * 100) + "%" }} /></div><strong>{Number(day.totalHits || 0).toLocaleString()}</strong></div>) : <p className="historical-key-muted">Daily activity is not available for this member yet.</p>}</div>
              <div className="historical-event-feed"><h3>Event log feed</h3>{memberDetail.logs.length ? memberDetail.logs.slice(0, 80).map(log => <article key={log.logId}><div><strong>{log.title || "Halloween-related activity"}</strong><small>{log.eventYear ? "Event " + log.eventYear + " · " : ""}{formatWhen(log.timestamp)} · Log #{log.logId}</small></div><div>{log.isHit && <span className="event-hit-pill">HIT</span>}{(log.labels || []).map(label => <span className="event-label-pill" key={label}>{label.replaceAll("_", " ")}</span>)}</div></article>) : <p className="historical-key-muted">No event logs are available for this member yet.</p>}</div>
            </> : <p className="historical-key-muted">No member details loaded.</p>}
          </section>}
          <div className="coverage-grid"><div><small>LEADERBOARD</small><strong>Faction-wide</strong><span>Shared historical totals and member profiles</span></div><div><small>LOG DETAIL</small><strong>By event year</strong><span>All-time detail preserves each recorded year and collection timestamp</span></div><div><small>KEY REQUIREMENT</small><strong>Full or eligible Custom</strong><span>Each member controls their own collection key</span></div></div>
        </section>
      )}
      <footer className="module-footer"><span>Signed in as {playerName}</span></footer>
    </main>
  )
}
type PrivateLiveConnectionStatus = {
  connected: boolean
  key: {
    lastFour: string
    includeNetworth: boolean
    shareWithFaction: boolean
    consentedAt: string | null
    lastCollectedAt: string | null
    lastError: string | null
  } | null
  snapshot: { capturedAt: string } | null
}

type EventHistoryConsentStatus = {
  connected: boolean
  previouslyConsented: boolean
  key: {
    lastFour: string
    accessLevel: string
    consentVersion: string
    consentedAt: string
    lastValidatedAt: string
  } | null
}

type GymTrainingHistoryStatus = {
  collectionEnabled: boolean
  connected: boolean
  key: { lastFour: string; accessLevel: string; lastValidatedAt: string } | null
  job: { status: string; pagesCollected: number; logsScanned: number; logsCollected: number; lastError: string | null; updatedAt: string | null; completedAt: string | null } | null
  totalLogs: number
  logs: Array<{ logId: string; timestamp: number; category: string | null; title: string | null; record: unknown }>
}

type PortalConsentSnapshot = {
  required: boolean
  consent: {
    policyVersion?: string
    acknowledgedAt?: string
    apiKeyUsageAccepted?: boolean
    apiKeyConsentAcknowledgedAt?: string | null
    historicalCollectionEnabled?: boolean
    privateDataVisibility?: "self" | "faction_access" | "faction_members"
    shareHalloweenHistory?: boolean
    sharePrivateLive?: boolean
    shareNetworth?: boolean
  } | null
}

type AccountSettingsProps = WorkspaceProps & {
  apiBase: string
  sessionToken: string
  onCompaniesChanged: (companies: SavedCompanySummary[]) => void
  onLoginKeyChanged: (saved: boolean) => void
}

export function AccountSettingsWorkspace(props: AccountSettingsProps) {
  const [loginKey, setLoginKey] = useState("")
  const [loginBusy, setLoginBusy] = useState(false)
  const [companyBusy, setCompanyBusy] = useState(false)
  const [secondaryCompanyKey, setSecondaryCompanyKey] = useState("")
  const [sessionBusy, setSessionBusy] = useState(false)
  const [accountError, setAccountError] = useState("")
  const [accountNotice, setAccountNotice] = useState("")
  const [privateLiveStatus, setPrivateLiveStatus] = useState<PrivateLiveConnectionStatus | null>(null)
  const [privateLiveBusy, setPrivateLiveBusy] = useState(false)
  const [halloweenHistoryStatus, setHalloweenHistoryStatus] = useState<EventHistoryConsentStatus | null>(null)
  const [christmasTownHistoryStatus, setChristmasTownHistoryStatus] = useState<EventHistoryConsentStatus | null>(null)
  const [gymTrainingHistory, setGymTrainingHistory] = useState<GymTrainingHistoryStatus | null>(null)
  const [portalConsentStatus, setPortalConsentStatus] = useState<PortalConsentSnapshot | null>(null)
  const [eventHistoryBusy, setEventHistoryBusy] = useState(false)

  const loadPortalConsentStatus = async () => {
    const response = await fetch(props.apiBase + "/api/me/portal-consent", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    })
    const payload = await response.json() as PortalConsentSnapshot & { error?: string }
    if (!response.ok) throw new Error(payload.error || "Could not load your privacy and API-key consents.")
    setPortalConsentStatus(payload)
    return payload
  }

  const loadHalloweenHistoryStatus = async () => {
    const response = await fetch(props.apiBase + "/api/me/halloween/key", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    })
    const payload = await response.json() as EventHistoryConsentStatus & { error?: string }
    if (!response.ok) throw new Error(payload.error || "Could not load Halloween history settings.")
    setHalloweenHistoryStatus(payload)
    return payload
  }

  const loadChristmasTownHistoryStatus = async () => {
    const response = await fetch(props.apiBase + "/api/me/christmas-town/key", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    })
    const payload = await response.json() as EventHistoryConsentStatus & { error?: string }
    if (!response.ok) throw new Error(payload.error || "Could not load Christmas Town history settings.")
    setChristmasTownHistoryStatus(payload)
    return payload
  }

  const loadGymTrainingHistory = async () => {
    const response = await fetch(props.apiBase + "/api/me/gym-training/history", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    })
    const payload = await response.json() as GymTrainingHistoryStatus & { error?: string }
    if (!response.ok) throw new Error(payload.error || "Could not load gym training history.")
    setGymTrainingHistory(payload)
    return payload
  }

  const startGymTrainingCollection = async () => {
    if (eventHistoryBusy) return
    setEventHistoryBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/me/gym-training/collect", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string; queued?: boolean; alreadyComplete?: boolean; job?: { status: string } }
      if (!response.ok) throw new Error(payload.error || "Could not queue gym training history.")
      await loadGymTrainingHistory()
      setAccountNotice(payload.alreadyComplete
        ? "Your gym training history is already complete."
        : payload.queued ? "Your private gym training history backfill has been queued."
        : "Your gym training history collection is " + String(payload.job?.status ?? "in progress") + ".")
    } catch (caught) {
      setAccountError(caught instanceof Error ? caught.message : "Could not start gym training history collection.")
    } finally { setEventHistoryBusy(false) }
  }

  const disconnectEventHistory = async (kind: "halloween" | "christmas-town") => {
    const status = kind === "halloween" ? halloweenHistoryStatus : christmasTownHistoryStatus
    if (eventHistoryBusy || !status?.connected) return
    const label = kind === "halloween" ? "Halloween historical" : "Christmas Town"
    if (!window.confirm("Disable " + label + " collection? The encrypted event key will be removed, active collection jobs will stop, and previously collected records will be retained.")) return
    setEventHistoryBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/me/" + kind + "/key", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not disable " + label + " collection.")
      if (kind === "halloween") await loadHalloweenHistoryStatus()
      else await loadChristmasTownHistoryStatus()
      setAccountNotice(label + " collection is disabled. Your first-consent record and previously collected history were retained.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not disable event-history collection.") }
    finally { setEventHistoryBusy(false) }
  }

  const loadPrivateLiveStatus = async () => {
    const response = await fetch(props.apiBase + "/api/me/private-live/key", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    })
    const payload = await response.json() as { error?: string } & Partial<PrivateLiveConnectionStatus>
    if (!response.ok) throw new Error(payload.error || "Could not load your private live connection status.")
    setPrivateLiveStatus(payload as PrivateLiveConnectionStatus)
    return payload as PrivateLiveConnectionStatus
  }

  useEffect(() => {
    void loadPrivateLiveStatus().catch(caught => {
      setAccountError(caught instanceof Error ? caught.message : "Could not load your private live connection status.")
    })
    void loadPortalConsentStatus().catch(caught => {
      setAccountError(caught instanceof Error ? caught.message : "Could not load your privacy and API-key consents.")
    })
    void Promise.all([loadHalloweenHistoryStatus(), loadChristmasTownHistoryStatus(), loadGymTrainingHistory()]).catch(caught => {
      setAccountError(caught instanceof Error ? caught.message : "Could not load historical collection settings.")
    })
  }, [props.apiBase, props.sessionToken])

  const refreshPrivateLive = async () => {
    if (privateLiveBusy || !privateLiveStatus?.connected) return
    setPrivateLiveBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/me/private-live/refresh", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string; warning?: string | null }
      if (!response.ok) throw new Error(payload.error || "Could not refresh private live data.")
      await loadPrivateLiveStatus()
      setAccountNotice(payload.warning || "Your latest bars and cooldowns were refreshed.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not refresh private live data.") }
    finally { setPrivateLiveBusy(false) }
  }

  const disconnectPrivateLive = async () => {
    if (privateLiveBusy || !privateLiveStatus?.connected) return
    if (!window.confirm("Disconnect your private live Torn key? This deletes the encrypted key and removes your current faction-shared bars, cooldowns and optional networth snapshot.")) return
    setPrivateLiveBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/me/private-live/key", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not disconnect your private live key.")
      await loadPrivateLiveStatus()
      setAccountNotice("Your private live key and current faction-shared snapshot were deleted.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not disconnect your private live key.") }
    finally { setPrivateLiveBusy(false) }
  }

  const refreshCompanies = async () => {
    const response = await fetch(props.apiBase + "/api/me/companies", { headers: { Authorization: "Bearer " + props.sessionToken } })
    const payload = await response.json() as { error?: string; companies?: SavedCompanySummary[] }
    if (!response.ok) throw new Error(payload.error || "Could not refresh your company connections.")
    const companies = payload.companies || []
    props.onCompaniesChanged(companies)
    return companies
  }

  const replaceLoginKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!loginKey.trim() || loginBusy) return
    setLoginBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/auth/key", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: loginKey.trim() }),
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not update your faction login key.")
      setLoginKey("")
      props.onLoginKeyChanged(true)
      let companyNotice = ""
      try {
        const companyResponse = await fetch(props.apiBase + "/api/auth/company-key", {
          method: "POST",
          headers: { Authorization: "Bearer " + props.sessionToken, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
        if (companyResponse.ok) {
          const company = await companyResponse.json() as { companyName?: string }
          await refreshCompanies()
          companyNotice = " " + (company.companyName || "Your company") + " was also connected using your updated portal key."
        } else {
          // Company scopes are optional; preserve the successful portal-key update.
          await refreshCompanies().catch(() => undefined)
        }
      } catch { /* Company access must not undo or block a valid portal-key update. */ }
      setAccountNotice("Your faction login key was validated and replaced. Review the permissions available to the updated key before continuing." + companyNotice)
      props.onNavigate("/setup")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not update your faction login key.") }
    finally { setLoginBusy(false) }
  }

  const addCompanyKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (companyBusy) return
    setCompanyBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/auth/company-key", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
      const payload = await response.json() as { error?: string; companyId?: string | number; companyName?: string }
      if (!response.ok) throw new Error(payload.error || "Could not validate this company API key.")
      await refreshCompanies()
      setAccountNotice((payload.companyName || "Company connection") + " was validated and saved to your account.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not add this company API key.") }
    finally { setCompanyBusy(false) }
  }

  const addSecondaryCompanyKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!secondaryCompanyKey.trim() || companyBusy) return
    setCompanyBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/auth/company-key", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken, "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: secondaryCompanyKey.trim() }),
      })
      const payload = await response.json() as { error?: string; companyId?: string | number; companyName?: string }
      if (!response.ok) throw new Error(payload.error || "Could not validate this secondary company key.")
      setSecondaryCompanyKey("")
      await refreshCompanies()
      setAccountNotice((payload.companyName || "Company #" + payload.companyId) + " was added using a secondary company key.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not add the secondary company key.") }
    finally { setCompanyBusy(false) }
  }

  const removeCompanyKey = async (company: SavedCompanySummary) => {
    if (!company.can_remove_key || companyBusy) return
    if (!window.confirm("Remove the secondary API key for " + (company.company_name || "Company #" + company.company_id) + "? Saved company records and history will remain.")) return
    setCompanyBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/auth/company-key?companyId=" + encodeURIComponent(company.company_id), {
        method: "DELETE",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not remove the secondary company key.")
      await refreshCompanies()
      setAccountNotice("The secondary company key was removed. Saved company records and history were retained.")
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not remove the secondary company key.") }
    finally { setCompanyBusy(false) }
  }

  const signOutEverywhere = async () => {
    if (sessionBusy) return
    if (!window.confirm("Sign out this account on every device? This will end your current session too.")) return
    setSessionBusy(true); setAccountError(""); setAccountNotice("")
    try {
      const response = await fetch(props.apiBase + "/api/auth/sign-out-all", {
        method: "POST",
        headers: { Authorization: "Bearer " + props.sessionToken },
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || "Could not revoke account sessions.")
      props.onSignOut()
    } catch (caught) { setAccountError(caught instanceof Error ? caught.message : "Could not revoke account sessions.") }
    finally { setSessionBusy(false) }
  }

  const connectedCompanies = props.companies.filter(company => company.has_api_key === true)
  return (
    <main className="module-page settings-module">
      <header className="module-topbar"><a className="portal-brand" href="/" onClick={(event) => { event.preventDefault(); props.onNavigate("/") }}><span className="portal-brand-mark">NF</span><span><strong>Naughty Family</strong></span></a><button type="button" onClick={() => props.onNavigate("/")}>← Return to portal</button></header>
      <section className="module-heading"><h1>Settings</h1><p>Your API keys, sharing and privacy.</p></section>
      <section className="settings-member-card"><span className="portal-user-avatar">{props.playerName.slice(0, 2).toUpperCase() || "NS"}</span><div><strong>{props.playerName}</strong><small>Torn ID {props.playerId} · Naughty Souls member</small></div><span className="settings-badge">AUTHENTICATED</span></section>
      {accountError && <p className="settings-feedback error" role="alert">{accountError}</p>}
      {accountNotice && <p className="settings-feedback success" role="status">{accountNotice}</p>}
      <nav className="settings-section-nav" aria-label="Settings sections">
        <span>Jump to</span>
        <a href="#settings-api-key">Portal key</a><a href="#settings-company-connections">Company connections</a><a href="#settings-data-preferences">Data preferences</a><a href="#settings-private-live">Private live data</a><a href="#settings-halloween">Halloween</a><a href="#settings-christmas">Christmas Town</a><a href="#settings-gym">Gym history</a><a href="#settings-discord-dm">Discord DMs</a><a href="#settings-sessions">Sessions & access</a>
      </nav>
      <section className="settings-grid">
        <article id="settings-api-key" className="settings-card settings-card-wide">
          <h2>Portal API key</h2>
          <p>Your single Torn key verifies your identity and is used for member-specific data only where your own Torn permissions are required. Shared faction and market requests use the Worker service key. Replacements must belong to this same Torn player.</p>
          <span className={props.loginKeySaved ? "settings-connection good" : "settings-connection"}><i /> {props.loginKeySaved ? "Saved securely" : "Not saved"}</span>
          <form className="settings-inline-form" onSubmit={replaceLoginKey}>
            <label htmlFor="settings-login-key">Replace portal API key</label>
            <input id="settings-login-key" type="password" autoComplete="off" spellCheck={false} value={loginKey} onChange={event => setLoginKey(event.target.value)} placeholder="Paste your own Torn API key" disabled={loginBusy} />
            <button type="submit" disabled={loginBusy || !loginKey.trim()}>{loginBusy ? "Validating…" : "Validate & replace portal key"}</button>
            <span className="settings-form-hint">The key is validated against your Torn player ID and current faction membership before being saved.</span>
          </form>
        </article>
        <article id="settings-company-connections" className="settings-card settings-card-wide">
          <h2>Company API connections</h2>
          <p>Your primary portal key is tried first for your company. When you own multiple companies or need different access, add a secondary key for each additional company. Secondary keys are encrypted, checked against your Torn account owner ID, and used only for the matching company.</p>
          <div className="settings-connection good"><i /> {connectedCompanies.length} company connection{connectedCompanies.length === 1 ? "" : "s"} saved</div>
          <form className="settings-inline-form" onSubmit={addCompanyKey}>
            <button type="submit" disabled={companyBusy}>{companyBusy ? "Connecting…" : "Connect company using portal key"}</button>
          </form>
          <form className="settings-inline-form" onSubmit={addSecondaryCompanyKey}>
            <label htmlFor="settings-secondary-company-key">Add a secondary company API key</label>
            <input id="settings-secondary-company-key" type="password" autoComplete="off" spellCheck={false} value={secondaryCompanyKey} onChange={event => setSecondaryCompanyKey(event.target.value)} placeholder="Paste a key for another company you own" disabled={companyBusy} aria-describedby="settings-secondary-company-key-hint" />
            <button type="submit" disabled={companyBusy || !secondaryCompanyKey.trim()}>{companyBusy ? "Validating…" : "Validate & add secondary key"}</button>
            <span className="settings-form-hint" id="settings-secondary-company-key-hint">Use a Torn API key created under your own Torn account. It must resolve to Torn ID {props.playerId} and return the company you own. Grant only the Company scopes this workspace needs; the portal validates ownership before saving the encrypted key.</span>
          </form>
          <div className="settings-company-list">
            {connectedCompanies.length ? connectedCompanies.map(company => (
              <div className="settings-company-row" key={company.company_id}>
                <div><strong>{company.company_name || "Company #" + company.company_id}</strong><small>{company.company_type || "Company"} · ID {company.company_id} · {company.uses_portal_key ? "Portal key" : "Secondary key"}{company.key_last_four ? " •••• " + company.key_last_four : ""}</small></div>
                {company.can_remove_key && <button type="button" disabled={companyBusy} onClick={() => void removeCompanyKey(company)}>{companyBusy ? "Working…" : "Remove secondary key"}</button>}
              </div>
            )) : <p className="settings-form-hint">No company connections are saved yet. Connect your primary company or add a secondary company key.</p>}
          </div>
          <button type="button" className="settings-link-button" onClick={() => props.onNavigate("/company")}>Open Company Dashboard →</button>
        </article>
        <article id="settings-data-preferences" className="settings-card settings-card-wide">
          <h2>Central data preferences</h2>
          <p>This is the consent record that controls portal access, primary-key use, historical collection, and optional sharing. Your primary key must belong to your Torn account. Replacing that key requires fresh authorization.</p>
          <span className={portalConsentStatus && !portalConsentStatus.required ? "settings-connection good" : "settings-connection"}><i /> {!portalConsentStatus ? "Loading privacy consents…" : portalConsentStatus.required ? "Consent or primary-key authorization required" : "Current policy and primary API key authorized"}</span>
          <div className="settings-private-live-disclosure">
            <table><tbody>
              <tr><th>Privacy policy</th><td>{portalConsentStatus?.consent?.policyVersion ? "Acknowledged · " + portalConsentStatus.consent.policyVersion : portalConsentStatus ? "Acknowledgement required" : "Checking…"}</td></tr>
              <tr><th>Primary API key use</th><td>{portalConsentStatus?.consent?.apiKeyUsageAccepted ? "Your current saved Torn key is authorized" : "Authorize use of your current saved Torn key"}</td></tr>
              <tr><th>Historical collection</th><td>{portalConsentStatus?.consent?.historicalCollectionEnabled ? "Automatic after current policy and key authorization" : "Pending initial setup"}</td></tr>
              <tr><th>Private-data visibility</th><td>{portalConsentStatus?.consent?.privateDataVisibility === "faction_members" ? "All Naughty Souls members" : portalConsentStatus?.consent?.privateDataVisibility === "faction_access" ? "Faction Leaders / Staff / Council · Torn faction API access" : portalConsentStatus ? "Self only" : "Checking…"}</td></tr>
              <tr><th>Detailed networth</th><td>{portalConsentStatus?.consent?.shareNetworth ? "Visible within selected faction scope, subject to Torn key permissions" : "Off · private to you"}</td></tr>
            </tbody></table>
          </div>
          <p className="settings-form-hint">The recommended Custom Key Builder requests User profile/faction, personal stats, battlestats, job points, bars, cooldowns, gym, Halloween, perks, refills, attacks, networth and logs; Company profile/companies/employees/stock; Faction members/stats/contributors; Torn companies/gyms/items/log categories/types/stats; and Market Item Market listings. It also selects sensitive-data access. Only enable a scope you are comfortable granting. Shared faction and market requests use the Worker service key, not your member key.</p>
          <button type="button" onClick={() => props.onNavigate("/setup")}>Review privacy policy, API-key consent & data selections →</button>
        </article>
        <article id="settings-private-live" className="settings-card settings-card-wide settings-private-live-card">
          <h2>Private live Torn connection</h2>
          <p>Use your saved portal API key to read your own bars and cooldowns. Its owner is verified against your signed-in Torn ID. The key itself is never shared; only your latest live snapshot is shared with authenticated Naughty Souls members.</p>
          <span className={privateLiveStatus?.connected ? "settings-connection good" : "settings-connection"}><i /> {privateLiveStatus?.connected ? "Connected securely · •••• " + (privateLiveStatus.key?.lastFour || "••••") : privateLiveStatus ? "Not connected" : "Checking connection…"}</span>
          {privateLiveStatus?.connected && <div className="settings-private-live-meta">
            <span>Last snapshot <strong>{privateLiveStatus.snapshot?.capturedAt ? new Date(privateLiveStatus.snapshot.capturedAt).toLocaleString() : "Not available"}</strong></span>
            <span>Optional networth <strong>{privateLiveStatus.key?.includeNetworth ? "Enabled" : "Off"}</strong></span>
            {privateLiveStatus.key?.lastError && <span className="settings-private-live-warning">Last refresh issue: {privateLiveStatus.key.lastError}</span>}
          </div>}
          <div className="settings-private-live-disclosure">
            <table><tbody>
              <tr><th>Data storage</th><td>Only the latest bars, cooldowns and optionally networth snapshot are retained while connected. No historical live-data archive is created.</td></tr>
              <tr><th>Data sharing</th><td>Latest snapshot follows your central Self / Faction Leaders-Staff-Council / All Members visibility level. Your API key is not shared.</td></tr>
              <tr><th>Purpose</th><td>Faction live-status display and member coordination. Detailed networth is a separate central preference.</td></tr>
              <tr><th>Key storage & sharing</th><td>Encrypted at rest; used by the API Worker only to request data belonging to your own Torn account.</td></tr>
              <tr><th>Key access level</th><td>The key must successfully return your own bars and cooldowns. Detailed networth is requested only when centrally enabled and Torn confirms access.</td></tr>
            </tbody></table>
          </div>
          {!privateLiveStatus?.connected && <div className="settings-inline-form">
            <p>Connection and sharing permissions are managed through your central privacy preferences. Enabling them there will validate your saved member key and create the latest eligible snapshot.</p>
            <button type="button" onClick={() => props.onNavigate("/setup")}>Review privacy & data preferences →</button>
          </div>}
          {privateLiveStatus?.connected && <div className="settings-private-live-actions">
            <button type="button" disabled={privateLiveBusy} onClick={() => void refreshPrivateLive()}>{privateLiveBusy ? "Working…" : "Refresh my live data ↻"}</button>
            <button type="button" disabled={privateLiveBusy} onClick={() => void disconnectPrivateLive()}>Disconnect & delete snapshot</button>
          </div>}
        </article>
        <article id="settings-halloween" className="settings-card settings-card-wide">
          <h2>Halloween historical collection</h2>
          <p>Manage the member-key connection used for personal event logs and detailed attack outcomes. Collection starts automatically after policy and key authorization. Halloween history visibility follows your central Self / Faction Leaders-Staff-Council / All Members setting; your key is encrypted and used only for your own Torn account.</p>
          <span className={halloweenHistoryStatus?.connected && halloweenHistoryStatus.key ? "settings-connection good" : "settings-connection"}><i /> {!halloweenHistoryStatus ? "Checking key connection…" : halloweenHistoryStatus.connected && halloweenHistoryStatus.key ? "Enabled securely · •••• " + (halloweenHistoryStatus.key.lastFour || "••••") : halloweenHistoryStatus.previouslyConsented ? "Previously authorized · currently disabled or updated consent required" : "Initial consent not yet given"}</span>
          {!halloweenHistoryStatus ? <p className="settings-form-hint">Loading your Halloween collection settings…</p> : halloweenHistoryStatus.connected && halloweenHistoryStatus.key ? (
            <div className="settings-inline-form"><p className="settings-form-hint">Last key validation: {halloweenHistoryStatus.key.lastValidatedAt ? new Date(halloweenHistoryStatus.key.lastValidatedAt).toLocaleString() : "Not available"}. Disabling removes the encrypted event key and cancels active collection, but retains archived records.</p><button type="button" disabled={eventHistoryBusy} onClick={() => void disconnectEventHistory("halloween")}>Disable Halloween collection</button></div>
          ) : (
            <div className="settings-inline-form"><p className="settings-form-hint">Historical collection permission is managed centrally. After opting in, the portal validates your key and automatically queues eligible Halloween years. Some years may still need your personal Trick-or-Treat start time.</p><button type="button" onClick={() => props.onNavigate("/setup")}>Review central data preferences →</button></div>
          )}
        </article>
        <article id="settings-christmas" className="settings-card settings-card-wide">
          <h2>Christmas Town personal history</h2>
          <p>Manage the member-key connection used for your own Christmas Town User → Log history. Collection permission is controlled in central data preferences. Records remain private to your account and are not shared in faction reports.</p>
          <span className={christmasTownHistoryStatus?.connected && christmasTownHistoryStatus.key ? "settings-connection good" : "settings-connection"}><i /> {!christmasTownHistoryStatus ? "Checking key connection…" : christmasTownHistoryStatus.connected && christmasTownHistoryStatus.key ? "Enabled securely · •••• " + (christmasTownHistoryStatus.key.lastFour || "••••") : christmasTownHistoryStatus.previouslyConsented ? "Previously authorized · currently disabled" : "Initial consent not yet given"}</span>
          {!christmasTownHistoryStatus ? <p className="settings-form-hint">Loading your Christmas Town collection settings…</p> : christmasTownHistoryStatus.connected && christmasTownHistoryStatus.key ? (
            <div className="settings-inline-form"><p className="settings-form-hint">Last key validation: {christmasTownHistoryStatus.key.lastValidatedAt ? new Date(christmasTownHistoryStatus.key.lastValidatedAt).toLocaleString() : "Not available"}. Disabling removes the encrypted event key and cancels active collection, but retains your archive.</p><button type="button" disabled={eventHistoryBusy} onClick={() => void disconnectEventHistory("christmas-town")}>Disable Christmas Town collection</button></div>
          ) : (
            <div className="settings-inline-form"><p className="settings-form-hint">Historical collection permission is managed centrally. When enabled, the portal automatically queues eligible Christmas Town event-year archives using your own member key.</p><button type="button" onClick={() => props.onNavigate("/setup")}>Review central data preferences →</button></div>
          )}
        </article>
        <article id="settings-gym" className="settings-card settings-card-wide gym-training-history">
          <h2>Gym training history</h2>
          <p>Your own gym-training activity is imported from your Torn User → Log records. It remains private to your account and is never included in faction reports.</p>
          <span className={gymTrainingHistory?.connected && gymTrainingHistory.collectionEnabled ? "settings-connection good" : "settings-connection"}><i /> {!gymTrainingHistory ? "Checking history connection…" : !gymTrainingHistory.collectionEnabled ? "Historical collection is disabled" : gymTrainingHistory.connected ? "Connected securely · •••• " + (gymTrainingHistory.key?.lastFour || "••••") : "User → Log connection required"}</span>
          {gymTrainingHistory?.job && <div className="settings-form-hint">
            <strong>{gymTrainingHistory.job.status === "complete" ? "Import complete" : gymTrainingHistory.job.status === "failed" ? "Import needs attention" : gymTrainingHistory.job.status === "cancelled" ? "Import cancelled" : "Import " + gymTrainingHistory.job.status}</strong>
            <p>{gymTrainingHistory.job.logsCollected.toLocaleString()} gym-training entries saved from {gymTrainingHistory.job.logsScanned.toLocaleString()} log records across {gymTrainingHistory.job.pagesCollected.toLocaleString()} pages. {gymTrainingHistory.totalLogs.toLocaleString()} total entries are available.</p>
            {gymTrainingHistory.job.lastError && <p role="status">{gymTrainingHistory.job.lastError}</p>}
          </div>}
          {gymTrainingHistory?.logs?.length ? <div className="gym-training-history-list">
            <strong>Recent training activity</strong>
            {gymTrainingHistory.logs.slice(0, 8).map(log => (
              <div className="gym-training-history-row" key={log.logId}>
                <span>{log.title || "Gym training"}</span>
                <small>{new Date(log.timestamp * 1000).toLocaleString()}</small>
              </div>
            ))}
          </div> : <p className="settings-form-hint">No gym-training log entries have been imported yet.</p>}
          {(!gymTrainingHistory?.collectionEnabled || !gymTrainingHistory.connected) ? (
            <button type="button" onClick={() => props.onNavigate("/setup")}>Review central privacy & data preferences →</button>
          ) : gymTrainingHistory.job?.status === "failed" || gymTrainingHistory.job?.status === "cancelled" ? (
            <button type="button" disabled={eventHistoryBusy} onClick={() => void startGymTrainingCollection()}>{eventHistoryBusy ? "Queueing…" : "Retry gym training history"}</button>
          ) : null}
        </article>
        <DiscordDmSettingsCard apiBase={props.apiBase} sessionToken={props.sessionToken} />
        <article id="settings-sessions" className="settings-card settings-card-wide">
          <h2>Sessions & access</h2>
          <p>Revoke all active sessions when you suspect another device may still have access. You will be signed out here as well.</p>
          <span className="settings-connection good"><i /> Member session active</span>
          <button type="button" disabled={sessionBusy} onClick={() => void signOutEverywhere()}>{sessionBusy ? "Revoking sessions…" : "Sign out on all devices"}</button>
        </article>
      </section>
      <footer className="module-footer"><button type="button" onClick={props.onSignOut}>Sign out</button></footer>
    </main>
  )
}

type PortalSetupWorkspaceProps = {
  playerName: string
  playerId: string
  apiBase: string
  sessionToken: string
  onComplete: () => void
  onSignOut: () => void
  isEdit?: boolean
}

type PortalSetupResponse = Record<string, unknown> & { error?: string }

export function PortalSetupWorkspace(props: PortalSetupWorkspaceProps) {
  const [policyAccepted, setPolicyAccepted] = useState(false)
  const [policyAcknowledgementRequired, setPolicyAcknowledgementRequired] = useState(true)
  const [apiKeyUsageAccepted, setApiKeyUsageAccepted] = useState(false)
  const [preferencesLoaded, setPreferencesLoaded] = useState(false)
  const [privateDataVisibility, setPrivateDataVisibility] = useState<"self" | "faction_access" | "faction_members">("self")
  const [shareNetworth, setShareNetworth] = useState(false)
  const [secondaryCompanyKey, setSecondaryCompanyKey] = useState("")
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState("")
  const [notices, setNotices] = useState<string[]>([])
  const [warnings, setWarnings] = useState<string[]>([])

  useEffect(() => {
    let cancelled = false
    setPreferencesLoaded(false)
    void fetch(props.apiBase + "/api/me/portal-consent", {
      headers: { Authorization: "Bearer " + props.sessionToken },
    }).then(async response => {
      const payload = await response.json() as PortalSetupResponse
      if (!response.ok) throw new Error(payload.error || "Could not load your data preferences.")
      if (cancelled) return
      const consent = payload.consent && typeof payload.consent === "object"
        ? payload.consent as Record<string, unknown>
        : null

      // The API's required flag is authoritative. Existing preferences are
      // retained on a policy upgrade, but the updated notice and primary-key
      // authorization must be acknowledged in the form before the gate opens.
      const policyRequired = payload.policyAcknowledgementRequired === true
      if (consent) {
        setPrivateDataVisibility(consent.privateDataVisibility === "faction_access" || consent.privateDataVisibility === "faction_members"
          ? consent.privateDataVisibility
          : "self")
        setShareNetworth(consent.shareNetworth === true)
        const keyConsentCurrent = consent.apiKeyUsageAccepted === true
        setApiKeyUsageAccepted(keyConsentCurrent)
      } else {
        setApiKeyUsageAccepted(false)
      }
      setPolicyAcknowledgementRequired(policyRequired)
      setPolicyAccepted(!policyRequired)
      setPreferencesLoaded(true)
    }).catch(caught => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : "Could not load your data preferences.")
    })
    return () => { cancelled = true }
  }, [props.apiBase, props.sessionToken, props.isEdit])

  const request = async (
    path: string,
    method: "GET" | "POST" = "GET",
    body?: Record<string, unknown>,
  ): Promise<PortalSetupResponse> => {
    const response = await fetch(props.apiBase + path, {
      method,
      headers: {
        Authorization: "Bearer " + props.sessionToken,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const payload = await response.json().catch(() => ({})) as PortalSetupResponse
    if (!response.ok) {
      throw new Error(typeof payload.error === "string" ? payload.error : "The portal request could not be completed.")
    }
    return payload
  }

  const completeSetup = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!policyAccepted || !apiKeyUsageAccepted || busy || saved) return
    setBusy(true)
    setError("")
    setNotices([])
    setWarnings([])
    const nextNotices: string[] = []
    const nextWarnings: string[] = []

    try {
      await request("/api/me/portal-consent", "POST", {
        policyAccepted: true,
        apiKeyUsageAccepted: true,
        consentVersion: "portal-data-policy-v4",
        historicalCollectionEnabled: true,
        privateDataVisibility,
        shareHalloweenHistory: privateDataVisibility !== "self",
        sharePrivateLive: privateDataVisibility !== "self",
        shareNetworth: privateDataVisibility !== "self" && shareNetworth,
      })
      nextNotices.push("Your privacy acknowledgement and data preferences were saved.")

      if (privateDataVisibility !== "self") {
        try {
          const live = await request("/api/me/private-live/key", "POST")
          nextNotices.push(typeof live.warning === "string"
            ? live.warning
            : "Your latest member-owned bars and cooldown snapshot was connected for the selected faction visibility.")
        } catch (caught) {
          nextWarnings.push("The selected faction visibility was saved, but live bars/cooldowns could not be connected: " +
            (caught instanceof Error ? caught.message : "Torn did not accept the required member-key permissions."))
        }
      }

      {
        let halloweenReady = false
        try {
          await request("/api/me/halloween/key", "POST")
          halloweenReady = true
          nextNotices.push("Your Halloween historical collection authorization was validated.")
        } catch (caught) {
          nextWarnings.push("Halloween history could not be enabled: " +
            (caught instanceof Error ? caught.message : "The member key did not provide the required log and attack access."))
        }

        if (halloweenReady) {
          try {
            const archive = await request("/api/me/halloween/archive?year=all")
            const years = Array.isArray(archive.eventYears)
              ? archive.eventYears.filter((year): year is number => Number.isInteger(year))
              : []
            if (!years.length) {
              nextNotices.push("Halloween history is enabled. No event years are currently registered for backfill.")
            }
            for (const year of years) {
              try {
                const queued = await request("/api/me/halloween/collect", "POST", { year })
                const logStatus = queued.logCollection && typeof queued.logCollection === "object"
                  ? (queued.logCollection as Record<string, unknown>).status
                  : "queued"
                nextNotices.push("Halloween " + year + " collection: " + String(logStatus) + ".")
              } catch (caught) {
                nextWarnings.push("Halloween " + year + " remains pending: " +
                  (caught instanceof Error ? caught.message : "Its historical collection could not be queued."))
              }
            }
          } catch (caught) {
            nextWarnings.push("Halloween access was saved, but the available event years could not be read: " +
              (caught instanceof Error ? caught.message : "The archive request failed."))
          }
        }

        try {
          await request("/api/me/gym-training/key", "POST")
          const gymJob = await request("/api/me/gym-training/collect", "POST")
          nextNotices.push(gymJob.alreadyComplete
            ? "Your private gym training history is already complete."
            : "Your private gym training history backfill has been queued.")
        } catch (caught) {
          nextWarnings.push("Gym training history could not be enabled: " +
            (caught instanceof Error ? caught.message : "The member key needs unrestricted User → Log access."))
        }

        let christmasReady = false
        try {
          await request("/api/me/christmas-town/key", "POST")
          christmasReady = true
          nextNotices.push("Your Christmas Town historical collection authorization was validated.")
        } catch (caught) {
          nextWarnings.push("Christmas Town history could not be enabled: " +
            (caught instanceof Error ? caught.message : "The member key did not provide unrestricted log access."))
        }

        if (christmasReady) {
          try {
            const yesterday = new Date()
            yesterday.setUTCDate(yesterday.getUTCDate() - 1)
            const result = await request("/api/me/christmas-town/collect", "POST", {
              fromDate: "2021-12-01",
              toDate: yesterday.toISOString().slice(0, 10),
            })
            const jobs = Array.isArray(result.jobs) ? result.jobs.length : 0
            nextNotices.push("Christmas Town backfill was submitted for " + jobs + " event-year window(s).")
          } catch (caught) {
            nextWarnings.push("Christmas Town access was saved, but its history backfill could not be queued: " +
              (caught instanceof Error ? caught.message : "The collection request failed."))
          }
        }
      }

      if (secondaryCompanyKey.trim()) {
        try {
          const company = await request("/api/auth/company-key", "POST", { apiKey: secondaryCompanyKey.trim() })
          const companyName = typeof company.companyName === "string" ? company.companyName : "Your secondary company"
          nextNotices.push(companyName + " was validated and connected.")
          setSecondaryCompanyKey("")
        } catch (caught) {
          nextWarnings.push("The optional secondary company key was not saved: " +
            (caught instanceof Error ? caught.message : "Torn could not validate the company connection."))
        }
      }

      setNotices(nextNotices)
      setWarnings(nextWarnings)
      setSaved(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save your portal setup.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="portal-page portal-setup-page">
      <header className="portal-topbar">
        <a className="portal-brand" href="/" onClick={event => event.preventDefault()}>
          <span className="portal-brand-mark">NF</span>
          <span><strong>Naughty Family</strong></span>
        </a>
        <div className="portal-user">
          <span className="portal-user-avatar">{props.playerName.slice(0, 2).toUpperCase() || "NS"}</span>
          <span><strong>{props.playerName || "Faction member"}</strong><small>TORN ID {props.playerId || "—"}</small></span>
          <button type="button" onClick={props.onSignOut}>Sign out</button>
        </div>
      </header>

      <section className="portal-setup-shell">
        <div className="portal-setup-heading">
          <h1>{props.isEdit ? <>Your data, <em>your preferences.</em></> : <>Welcome to the <em>Naughty Family.</em></>}</h1>
          <p>{props.isEdit ? "Review and update your central collection and sharing permissions. Changes take effect when you save." : "Before entering the portal, review how your data is used and choose which optional collections and sharing features to enable. You can change these preferences later in Account Settings."}</p>
        </div>

        <form className="portal-setup-card" onSubmit={completeSetup}>
          <section className="portal-setup-section">
            <div className="portal-setup-section-heading"><span>01</span><div><h2>Data policy & privacy</h2><small>{props.isEdit ? "Previously acknowledged" : "Required acknowledgement"}</small></div></div>
            <div className="portal-setup-policy-grid">
              <article><strong>Your member API key</strong><p>Your primary key verifies your Torn identity and is used only for data tied to your account or features that require your personal Torn permissions. It is encrypted at rest by the portal API and is never stored in this browser's local storage.</p></article>
              <article><strong>Shared faction and market data</strong><p>Shared faction rosters/statistics and public market prices are requested with the portal Worker's own server-side service key. Your member key is not used for those shared requests.</p></article>
              <article><strong>Personal and historical data</strong><p>After you acknowledge this policy and authorize your primary key, supported history imports start automatically when Torn grants the required selections. Gym-training and Christmas Town history stay private to you. Halloween event history follows the single private-data visibility setting below.</p></article>
              <article><strong>Retention & revocation</strong><p>Historical collection starts after setup and continues while your portal key remains authorized. You can limit faction visibility to yourself at any time. Disconnecting a feature or replacing your key stops its future collection; previously collected history is retained under the portal retention policy.</p></article>
            </div>
            <label className="portal-setup-check portal-setup-required">
              <input type="checkbox" checked={policyAccepted} onChange={event => setPolicyAccepted(event.target.checked)} disabled={!policyAcknowledgementRequired || busy || saved} />
              <span><strong>I have read and acknowledge the current Naughty Family data policy and privacy notice.</strong><small>{policyAcknowledgementRequired ? "Required to enter the portal or continue after a policy update. This does not enable optional collection or sharing." : "The current policy acknowledgement is already on file. Review it here at any time."}</small></span>
            </label>
          </section>

          <section className="portal-setup-section">
            <div className="portal-setup-section-heading"><span>02</span><div><h2>Primary Torn API key use & permissions</h2><small>Required · Applies to your current primary key</small></div></div>
            <p>Use a Torn Custom API key created on your own account. The portal checks the permissions Torn actually grants and enables each feature only when its required selections are available. Grant only the scopes you are comfortable authorizing. Replacing your primary key requires fresh authorization.</p>
            <div className="portal-setup-policy-grid">
              <article><strong>Identity and membership</strong><p>User → Profile and faction membership are used to verify that the key belongs to you and that you are an active Naughty Souls member.</p></article>
              <article><strong>Personal feature data</strong><p>Depending on your choices and granted scopes, the member key may access User → Bars, Battlestats, Cooldowns, Job Points, Networth, Personal Stats, Gym, Perks, Refills, Calendar, Halloween, Log and Attacks. Log and Attacks are needed for the respective private-history collectors.</p></article>
              <article><strong>Company and reference data</strong><p>The recommended Custom Key Builder also selects Company → Companies, Employees, Profile and Stock, plus Torn → Companies, Gyms, Items, Log Categories and Log Types. These selections support your own company workspace and reference lookups.</p></article>
              <article><strong>Faction and sensitive-data selections</strong><p>The builder preselects Faction → Members, Stats and Contributors, and enables its sensitive-data option. Grant only the scopes you are comfortable authorizing. Actual access remains controlled by Torn's key settings.</p></article>
            </div>
            <label className="portal-setup-check portal-setup-required">
              <input type="checkbox" checked={apiKeyUsageAccepted} onChange={event => setApiKeyUsageAccepted(event.target.checked)} disabled={busy || saved} />
              <span><strong>I own this primary Torn API key and authorize Naughty Family to store and use it for the member-specific portal features I enable.</strong><small>The portal uses only the permissions Torn grants to this key. I can replace or delete it in Account Settings; replacement requires fresh consent.</small></span>
            </label>
          </section>

          <section className="portal-setup-section">
            <div className="portal-setup-section-heading"><span>03</span><div><h2>Historical data collection</h2><small>Automatic after setup · No additional collection opt-in</small></div></div>
            <p>Once you acknowledge this policy and authorize your primary key, the portal automatically validates the permissions it needs and queues supported history imports. Gym training and Christmas Town need unrestricted User → Log access. Halloween needs User → Log and User → Attacks. Missing scopes are reported as pending and are never silently treated as successful imports. Gym-training and Christmas Town records remain private to your account.</p>
            <div className="portal-setup-info-note"><strong>What happens after saving?</strong><small>The portal checks your key, starts eligible historical backfills, and continues processing them in the background. Collection is not a separate sharing permission: the visibility choice below controls who may view supported faction-facing private data.</small></div>
          </section>

          <section className="portal-setup-section">
            <div className="portal-setup-section-heading"><span>04</span><div><h2>Private-data visibility</h2><small>One setting · Applies to Halloween history and faction live snapshots</small></div></div>
            <p>Choose who can view your Halloween event history and latest bars/cooldowns. Your gym-training and Christmas Town history always remain private to you. You can change this setting later in Account Settings.</p>
            <div className="portal-setup-key-choice">
              <label className="portal-setup-check">
                <input type="radio" name="private-data-visibility" value="self" checked={privateDataVisibility === "self"} onChange={() => setPrivateDataVisibility("self")} disabled={busy || saved} />
                <span><strong>Self only · Default</strong><small>Only you can view your private event history and live snapshot.</small></span>
              </label>
              <label className="portal-setup-check">
                <input type="radio" name="private-data-visibility" value="faction_access" checked={privateDataVisibility === "faction_access"} onChange={() => setPrivateDataVisibility("faction_access")} disabled={busy || saved} />
                <span><strong>Faction Leaders / Staff / Council</strong><small>Visible to you and members whose own Torn /key/info response confirms <code>faction: true</code>.</small></span>
              </label>
              <label className="portal-setup-check">
                <input type="radio" name="private-data-visibility" value="faction_members" checked={privateDataVisibility === "faction_members"} onChange={() => setPrivateDataVisibility("faction_members")} disabled={busy || saved} />
                <span><strong>All Naughty Souls members</strong><small>Visible to you and all currently verified members of Naughty Souls.</small></span>
              </label>
            </div>
            <label className={"portal-setup-check portal-setup-subcheck" + (privateDataVisibility === "self" ? " is-disabled" : "")}>
              <input type="checkbox" checked={shareNetworth} onChange={event => setShareNetworth(event.target.checked)} disabled={privateDataVisibility === "self" || busy || saved} />
              <span><strong>Also share my detailed networth breakdown.</strong><small>Separate, optional permission. Available only when faction visibility is enabled and Torn grants the key access to detailed networth.</small></span>
            </label>
          </section>

          <section className="portal-setup-section">
            <div className="portal-setup-section-heading"><span>05</span><div><h2>Secondary company API key</h2><small>Optional · Can be added later</small></div></div>
            <p>You may add a separate key for another company connection. It is used only for the company returned by Torn and is not used for portal login, member identity, faction collection or market requests.</p>
            <label className="portal-setup-input-label" htmlFor="portal-setup-company-key">Additional company API key</label>
            <input id="portal-setup-company-key" className="portal-setup-input" type="password" autoComplete="off" spellCheck={false} value={secondaryCompanyKey} onChange={event => setSecondaryCompanyKey(event.target.value)} placeholder="Leave blank to skip" disabled={busy || saved} />
            <small className="portal-setup-field-hint">Your primary portal key remains your member identity key. No secondary company key is required to finish setup.</small>
          </section>

          {error && <div className="portal-setup-alert is-error" role="alert">{error}</div>}
          {warnings.length > 0 && <div className="portal-setup-alert is-warning" role="status"><strong>Some optional connections need attention</strong>{warnings.map((message, index) => <p key={index}>{message}</p>)}</div>}
          {notices.length > 0 && <div className="portal-setup-alert is-success" role="status"><strong>Setup saved</strong>{notices.map((message, index) => <p key={index}>{message}</p>)}</div>}

          {!saved ? (
            <div className="portal-setup-actions">
              <button type="submit" className="portal-setup-primary" disabled={!policyAccepted || !apiKeyUsageAccepted || busy || !preferencesLoaded}>
                {busy ? "Saving preferences & starting eligible collections…" : props.isEdit ? "Save data preferences" : "Save preferences & finish setup"}
              </button>
              <small>Optional choices can remain off. You can update them later in Account Settings.</small>
            </div>
          ) : (
            <div className="portal-setup-actions">
              <button type="button" className="portal-setup-primary" onClick={props.onComplete}>{props.isEdit ? "Return to Account Settings" : "Enter Naughty Family Portal"} <span>→</span></button>
              <small>Your central preferences are saved. Eligible historical jobs have been submitted and will continue in the background.</small>
            </div>
          )}
        </form>
      </section>
    </main>
  )
}
