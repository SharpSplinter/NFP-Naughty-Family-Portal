export type TornStatsFreshness = "fresh" | "stale" | "unknown" | "future"
export type TornStatsPersonalMetric =
  | "xantaken"
  | "refills"
  | "statenhancersused"
  | "attackswon"
  | "defendswon"
  | "networth"
  | "defendslost"
  | "elorating"
export type TornStatsPersonalSource = "personalstats" | "compare" | "torn-v2-fetch"

export type TornStatsBattleStats = {
  strength: number | null
  defense: number | null
  speed: number | null
  dexterity: number | null
  total: number | null
}

export type TornStatsPersonalStatSample = {
  value: number
  timestamp: number | null
  source: TornStatsPersonalSource
}

export type TornStatsMemberSnapshot = {
  userId: string
  name: string | null
  level: number | null
  position: string | null
  battleStats: TornStatsBattleStats | null
  battleStatsTimestamp: number | null
  battleStatsTimestampSource: "timestamp" | "relative" | "unknown"
  battleStatsFreshness: TornStatsFreshness
  personalStats: Partial<Record<TornStatsPersonalMetric, number>>
  personalStatSamples: Partial<Record<TornStatsPersonalMetric, TornStatsPersonalStatSample>>
  personalStatsTimestamp: number | null
  personalStatsFreshness: TornStatsFreshness
  missingPersonalStats: TornStatsPersonalMetric[]
  battleStatsLookupStatus: "available" | "missing" | "unavailable"
  personalStatsFallbackStatus: "not_needed" | "pending" | "completed" | "unavailable"
}

export type TornStatsCollectionSnapshot = {
  runId: string
  scheduledAt: string
  capturedAt: string
  members: TornStatsMemberSnapshot[]
}

export type WeeklyBattleStatsResult = {
  battleStatsGained: number | null
  battleStatsChangePercent: number | null
  startingBattleStatsTotal: number | null
  endingBattleStatsTotal: number | null
  battleStatsBaselineCapturedAt: string | null
  battleStatsEndingCapturedAt: string | null
  battleStatsBaselineTimestamp: number | null
  battleStatsEndingTimestamp: number | null
  battleStatsStatus: "complete" | "partial" | "waiting_for_baseline" | "waiting_for_update" | "stale" | "anomaly"
  battleStatsFreshness: TornStatsFreshness
  battleStatsAnomaly: boolean
}

export const TORNSTATS_PERSONAL_STATS_FRESHNESS_SECONDS = 60 * 60
export const TORNSTATS_BATTLE_STATS_FRESHNESS_SECONDS = 24 * 60 * 60
export const TORNSTATS_REQUIRED_PERSONAL_STATS: readonly TornStatsPersonalMetric[] = ["xantaken", "refills"]

const PERSONAL_LABELS: Record<string, TornStatsPersonalMetric> = {
  xanaxtaken: "xantaken",
  xantaken: "xantaken",
  refills: "refills",
  energyrefills: "refills",
  statenhancersused: "statenhancersused",
  attackswon: "attackswon",
  defendswon: "defendswon",
  networth: "networth",
  defendslost: "defendslost",
  elorating: "elorating",
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return null
}

function unixSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const seconds = value > 100_000_000_000 ? value / 1000 : value
    return seconds >= 100_000_000 && seconds <= 10_000_000_000 ? Math.floor(seconds) : null
  }
  if (typeof value === "string" && value.trim() !== "") {
    const numericValue = Number(value)
    if (Number.isFinite(numericValue)) return unixSeconds(numericValue)
    const parsedDate = Date.parse(value)
    return Number.isFinite(parsedDate) ? Math.floor(parsedDate / 1000) : null
  }
  return null
}

export function tornStatsTimestampFreshness(
  timestampSeconds: number | null,
  nowSeconds: number,
  maxAgeSeconds: number,
): TornStatsFreshness {
  if (timestampSeconds === null || !Number.isFinite(timestampSeconds)) return "unknown"
  if (!Number.isFinite(nowSeconds) || !Number.isFinite(maxAgeSeconds) || maxAgeSeconds < 0) return "unknown"
  if (timestampSeconds > nowSeconds + 300) return "future"
  return nowSeconds - timestampSeconds <= maxAgeSeconds ? "fresh" : "stale"
}

function relativeTimestamp(value: unknown, nowSeconds: number): number | null {
  if (typeof value !== "string") return null
  const normalized = value.trim().toLowerCase()
  if (!normalized || normalized === "unknown") return null
  if (normalized === "just now" || normalized === "a moment ago") return nowSeconds
  const match = normalized.match(/^(?:about\s+)?(\d+(?:\.\d+)?|a|an)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/)
  if (!match) return null
  const count = match[1] === "a" || match[1] === "an" ? 1 : Number(match[1])
  if (!Number.isFinite(count)) return null
  const unitSeconds: Record<string, number> = {
    second: 1,
    minute: 60,
    hour: 3600,
    day: 86400,
    week: 7 * 86400,
    month: 30 * 86400,
    year: 365 * 86400,
  }
  return Math.max(0, Math.floor(nowSeconds - count * unitSeconds[match[2]]))
}

function normalizedKey(value: string): string {
  return value.replace(/[^a-z0-9]/gi, "").toLowerCase()
}

function propertyByNormalizedName(root: Record<string, unknown>, names: string[]): unknown {
  const accepted = new Set(names.map(normalizedKey))
  for (const [key, value] of Object.entries(root)) {
    if (accepted.has(normalizedKey(key))) return value
  }
  return undefined
}

function personalMetricForLabel(label: string): TornStatsPersonalMetric | null {
  return PERSONAL_LABELS[normalizedKey(label)] ?? null
}

function personalStatTimestamp(
  source: unknown,
  fallback: unknown,
): number | null {
  return unixSeconds(source) ?? unixSeconds(fallback)
}

function parsePersonalStatsObject(
  value: unknown,
  timestampValue: unknown,
  source: "personalstats" | "compare",
  nowSeconds: number,
): Pick<TornStatsMemberSnapshot,
  "personalStats" | "personalStatSamples" | "personalStatsTimestamp" | "personalStatsFreshness" | "missingPersonalStats"
> {
  const personalStats: TornStatsMemberSnapshot["personalStats"] = {}
  const personalStatSamples: TornStatsMemberSnapshot["personalStatSamples"] = {}
  const root = isRecord(value) ? value : {}
  const timestamp = personalStatTimestamp(timestampValue, root.timestamp)
  for (const [label, raw] of Object.entries(root)) {
    if (normalizedKey(label) === "timestamp") continue
    const metric = personalMetricForLabel(label)
    if (!metric) continue
    const amount = isRecord(raw) ? numeric(raw.amount) : numeric(raw)
    if (amount === null) continue
    personalStats[metric] = amount
    personalStatSamples[metric] = { value: amount, timestamp, source }
  }
  const requiredSamples = TORNSTATS_REQUIRED_PERSONAL_STATS
    .map((metric) => personalStatSamples[metric])
    .filter((sample): sample is TornStatsPersonalStatSample => sample !== undefined)
  const oldestTimestamp = requiredSamples.length === 0
    ? timestamp
    : requiredSamples.reduce<number | null>((oldest, sample) => {
      if (sample.timestamp === null) return null
      return oldest === null ? sample.timestamp : Math.min(oldest, sample.timestamp)
    }, null)
  const missingPersonalStats = TORNSTATS_REQUIRED_PERSONAL_STATS.filter((metric) => personalStats[metric] === undefined)
  const freshness = oldestTimestamp === null
    ? "unknown"
    : tornStatsTimestampFreshness(oldestTimestamp, nowSeconds, TORNSTATS_PERSONAL_STATS_FRESHNESS_SECONDS)
  return {
    personalStats,
    personalStatSamples,
    personalStatsTimestamp: oldestTimestamp,
    personalStatsFreshness: freshness,
    missingPersonalStats,
  }
}

function battleStatsContainer(member: Record<string, unknown>, spy: Record<string, unknown> | null): Record<string, unknown> | null {
  const candidates: unknown[] = [
    spy?.battlestats,
    spy?.battle_stats,
    spy?.stats,
    spy,
    member.battlestats,
    member.battle_stats,
    member.battleStats,
  ]
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue
    const hasValue = ["strength", "defense", "speed", "dexterity", "total", "battle_stats_total"]
      .some((key) => propertyByNormalizedName(candidate, [key]) !== undefined)
    if (hasValue) return candidate
  }
  return null
}

function parseBattleStats(
  member: Record<string, unknown>,
  spy: Record<string, unknown> | null,
  nowSeconds: number,
): Pick<TornStatsMemberSnapshot,
  "battleStats" | "battleStatsTimestamp" | "battleStatsTimestampSource" | "battleStatsFreshness" | "battleStatsLookupStatus"
> {
  const values = battleStatsContainer(member, spy)
  if (!values) {
    return {
      battleStats: null,
      battleStatsTimestamp: null,
      battleStatsTimestampSource: "unknown",
      battleStatsFreshness: "unknown",
      battleStatsLookupStatus: "missing",
    }
  }
  const strength = numeric(propertyByNormalizedName(values, ["strength"]))
  const defense = numeric(propertyByNormalizedName(values, ["defense"]))
  const speed = numeric(propertyByNormalizedName(values, ["speed"]))
  const dexterity = numeric(propertyByNormalizedName(values, ["dexterity"]))
  let total = numeric(propertyByNormalizedName(values, ["total", "battlestatstotal"]))
  if (total === null && strength !== null && defense !== null && speed !== null && dexterity !== null) {
    total = strength + defense + speed + dexterity
  }
  if ([strength, defense, speed, dexterity, total].every((value) => value === null)) {
    return {
      battleStats: null,
      battleStatsTimestamp: null,
      battleStatsTimestampSource: "unknown",
      battleStatsFreshness: "unknown",
      battleStatsLookupStatus: "missing",
    }
  }
  // TornStats uses spy.difference (for example, "18 hours ago") to report the
  // age of a spy. compare.timestamp belongs to compare/personal stats, not the spy.
  const explicitTimestamp = unixSeconds(
    spy?.timestamp ?? spy?.updated_at ?? spy?.updatedAt ??
    values.timestamp ?? values.updated_at ?? member.spy_timestamp ?? member.spyTimestamp,
  )
  const relative = explicitTimestamp === null
    ? relativeTimestamp(spy?.difference ?? spy?.age ?? values.difference, nowSeconds)
    : null
  const timestamp = explicitTimestamp ?? relative
  return {
    battleStats: { strength, defense, speed, dexterity, total },
    battleStatsTimestamp: timestamp,
    battleStatsTimestampSource: explicitTimestamp !== null ? "timestamp" : relative !== null ? "relative" : "unknown",
    battleStatsFreshness: tornStatsTimestampFreshness(timestamp, nowSeconds, TORNSTATS_BATTLE_STATS_FRESHNESS_SECONDS),
    battleStatsLookupStatus: "available",
  }
}

export function mergeTornStatsMemberSnapshot(
  base: TornStatsMemberSnapshot,
  incoming: TornStatsMemberSnapshot,
): TornStatsMemberSnapshot {
  const incomingBattleIsBetter = incoming.battleStats !== null &&
    (base.battleStats === null ||
      (incoming.battleStatsTimestamp ?? 0) > (base.battleStatsTimestamp ?? 0) ||
      (base.battleStatsTimestamp === null && incoming.battleStatsTimestamp === null))
  const personalStatSamples = { ...base.personalStatSamples }
  for (const metric of Object.keys(incoming.personalStatSamples) as TornStatsPersonalMetric[]) {
    const candidate = incoming.personalStatSamples[metric]
    const existing = personalStatSamples[metric]
    if (!candidate) continue
    if (!existing || candidate.source === "torn-v2-fetch" ||
        (candidate.timestamp !== null && (existing.timestamp === null || candidate.timestamp > existing.timestamp))) {
      personalStatSamples[metric] = candidate
    }
  }
  const personalStats = Object.fromEntries(
    Object.entries(personalStatSamples).map(([metric, sample]) => [metric, sample?.value]),
  ) as TornStatsMemberSnapshot["personalStats"]
  const requiredSamples = TORNSTATS_REQUIRED_PERSONAL_STATS
    .map((metric) => personalStatSamples[metric])
    .filter((sample): sample is TornStatsPersonalStatSample => sample !== undefined)
  const timestamps = requiredSamples.map((sample) => sample.timestamp)
  const personalStatsTimestamp = requiredSamples.length === 0 || timestamps.some((value) => value === null)
    ? null
    : Math.min(...timestamps as number[])
  const missingPersonalStats = TORNSTATS_REQUIRED_PERSONAL_STATS.filter((metric) => personalStats[metric] === undefined)
  const personalStatsFreshness = missingPersonalStats.length || personalStatsTimestamp === null
    ? "unknown"
    : tornStatsTimestampFreshness(personalStatsTimestamp, Math.floor(Date.now() / 1000), TORNSTATS_PERSONAL_STATS_FRESHNESS_SECONDS)
  return {
    ...base,
    name: incoming.name ?? base.name,
    level: incoming.level ?? base.level,
    position: incoming.position ?? base.position,
    ...(incomingBattleIsBetter ? {
      battleStats: incoming.battleStats,
      battleStatsTimestamp: incoming.battleStatsTimestamp,
      battleStatsTimestampSource: incoming.battleStatsTimestampSource,
      battleStatsFreshness: incoming.battleStatsFreshness,
      battleStatsLookupStatus: incoming.battleStatsLookupStatus,
    } : {}),
    personalStats,
    personalStatSamples,
    personalStatsTimestamp,
    personalStatsFreshness,
    missingPersonalStats,
    personalStatsFallbackStatus: incoming.personalStatsFallbackStatus === "completed" ||
        incoming.personalStatsFallbackStatus === "unavailable"
      ? incoming.personalStatsFallbackStatus
      : base.personalStatsFallbackStatus,
  }
}

export function parseTornStatsFactionSpyResponse(
  payload: unknown,
  nowMs = Date.now(),
): TornStatsMemberSnapshot[] {
  if (!isRecord(payload) || payload.status === false) {
    throw new Error("TornStats could not return faction spy data.")
  }
  const faction = isRecord(payload.faction) ? payload.faction : null
  const rawMembers = faction && isRecord(faction.members) ? faction.members : null
  if (!rawMembers) throw new Error("TornStats faction response did not include a member map.")
  const nowSeconds = Math.floor(nowMs / 1000)
  return Object.entries(rawMembers)
    .filter(([userId, member]) => /^[1-9]\d*$/.test(userId) && isRecord(member))
    .map(([userId, rawMember]) => {
      const member = rawMember as Record<string, unknown>
      const spy = isRecord(member.spy) ? member.spy :
        (isRecord(member.spy_data) ? member.spy_data : isRecord(member.spyData) ? member.spyData : null)
      const personal = parsePersonalStatsObject(
        member.personalstats ?? member.personalStats,
        isRecord(member.personalstats) ? member.personalstats.timestamp : member.personalStatsTimestamp,
        "personalstats",
        nowSeconds,
      )
      const battle = parseBattleStats(member, spy, nowSeconds)
      return {
        userId,
        name: typeof member.name === "string" ? member.name : null,
        level: numeric(member.level),
        position: typeof member.position === "string" ? member.position : null,
        ...battle,
        ...personal,
        personalStatsFallbackStatus: "pending" as const,
      }
    })
    .sort((a, b) => (a.name ?? a.userId).localeCompare(b.name ?? b.userId) || a.userId.localeCompare(b.userId))
}

export function parseTornStatsUserSpyResponse(
  payload: unknown,
  userId: string,
  nowMs = Date.now(),
): TornStatsMemberSnapshot {
  if (!/^[1-9]\d*$/.test(userId)) throw new Error("Torn user ID must be a positive integer.")
  const nowSeconds = Math.floor(nowMs / 1000)
  const root = isRecord(payload) ? payload : {}
  const compare = isRecord(root.compare) ? root.compare : {}
  const rawCompareData = isRecord(compare.data) ? compare.data : {}
  const personal = parsePersonalStatsObject(rawCompareData, compare.timestamp, "compare", nowSeconds)
  const spy = isRecord(compare.spy) ? compare.spy : isRecord(root.spy) ? root.spy : null
  const member: Record<string, unknown> = {
    ...(isRecord(root.user) ? root.user : {}),
    ...(isRecord(root.member) ? root.member : {}),
  }
  const battle = parseBattleStats(member, spy, nowSeconds)
  return {
    userId,
    name: typeof member.name === "string" ? member.name : null,
    level: numeric(member.level),
    position: typeof member.position === "string" ? member.position : null,
    ...battle,
    ...personal,
    personalStatsFallbackStatus: "pending",
  }
}

export function shouldFetchTornStatsUserSpy(member: TornStatsMemberSnapshot): boolean {
  return member.battleStats === null || member.battleStatsFreshness !== "fresh"
}

export function shouldFetchTornPublicPersonalStats(member: TornStatsMemberSnapshot, nowMs = Date.now()): boolean {
  if (member.missingPersonalStats.length > 0) return true
  const nowSeconds = Math.floor(nowMs / 1000)
  return TORNSTATS_REQUIRED_PERSONAL_STATS.some((metric) => {
    const sample = member.personalStatSamples[metric]
    return !sample || tornStatsTimestampFreshness(
      sample.timestamp,
      nowSeconds,
      TORNSTATS_PERSONAL_STATS_FRESHNESS_SECONDS,
    ) !== "fresh"
  })
}

export function applyTornPublicPersonalStats(
  member: TornStatsMemberSnapshot,
  values: Record<string, number | null>,
  fetchedAt: string,
): TornStatsMemberSnapshot {
  const mapped: TornStatsMemberSnapshot["personalStatSamples"] = {}
  const fetchedSeconds = Math.floor(Date.parse(fetchedAt) / 1000)
  const safeFetchedSeconds = Number.isFinite(fetchedSeconds) ? fetchedSeconds : null
  for (const key of TORNSTATS_REQUIRED_PERSONAL_STATS) {
    const value = values[key]
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      mapped[key] = { value, timestamp: safeFetchedSeconds, source: "torn-v2-fetch" }
    }
  }
  const next = mergeTornStatsMemberSnapshot(member, {
    ...member,
    personalStats: {},
    personalStatSamples: mapped,
    personalStatsTimestamp: safeFetchedSeconds,
    personalStatsFreshness: safeFetchedSeconds === null ? "unknown" : "fresh",
    missingPersonalStats: TORNSTATS_REQUIRED_PERSONAL_STATS.filter((metric) => mapped[metric] === undefined),
    personalStatsFallbackStatus: "completed",
  })
  const missingPersonalStats = TORNSTATS_REQUIRED_PERSONAL_STATS.filter((metric) => next.personalStats[metric] === undefined)
  return {
    ...next,
    personalStatsFallbackStatus: missingPersonalStats.length === 0 ? "completed" : "unavailable",
    missingPersonalStats,
  }
}

export function battleStatsTotal(member: TornStatsMemberSnapshot | null | undefined): number | null {
  if (!member?.battleStats) return null
  const { strength, defense, speed, dexterity, total } = member.battleStats
  if (total !== null) return total
  if (strength === null || defense === null || speed === null || dexterity === null) return null
  return strength + defense + speed + dexterity
}

export function calculateWeeklyBattleStats(
  userId: string,
  snapshots: TornStatsCollectionSnapshot[],
  weekStartAt: string,
  weekEndAt: string,
  nowAt: string,
): WeeklyBattleStatsResult {
  const startMs = Date.parse(weekStartAt)
  const endMs = Date.parse(weekEndAt)
  const nowMs = Date.parse(nowAt)
  const empty: WeeklyBattleStatsResult = {
    battleStatsGained: null,
    battleStatsChangePercent: null,
    startingBattleStatsTotal: null,
    endingBattleStatsTotal: null,
    battleStatsBaselineCapturedAt: null,
    battleStatsEndingCapturedAt: null,
    battleStatsBaselineTimestamp: null,
    battleStatsEndingTimestamp: null,
    battleStatsStatus: "waiting_for_baseline",
    battleStatsFreshness: "unknown",
    battleStatsAnomaly: false,
  }
  if (![startMs, endMs, nowMs].every(Number.isFinite) || endMs <= startMs) return empty
  const eligible = snapshots
    .filter((snapshot) => {
      const scheduledMs = Date.parse(snapshot.scheduledAt)
      const capturedMs = Date.parse(snapshot.capturedAt)
      return Number.isFinite(scheduledMs) && Number.isFinite(capturedMs) &&
        scheduledMs >= startMs && scheduledMs <= endMs && capturedMs <= nowMs
    })
    .sort((a, b) =>
      Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt) ||
      Date.parse(a.capturedAt) - Date.parse(b.capturedAt),
    )
  const observations = eligible.flatMap((snapshot) => {
    const member = snapshot.members.find((candidate) => candidate.userId === userId)
    return member ? [{ snapshot, member, total: battleStatsTotal(member) }] : []
  })
  const freshnessFor = (sample: typeof observations[number]): TornStatsFreshness =>
    tornStatsTimestampFreshness(
      sample.member.battleStatsTimestamp,
      Math.floor(Date.parse(sample.snapshot.capturedAt) / 1000),
      TORNSTATS_BATTLE_STATS_FRESHNESS_SECONDS,
    )
  if (observations.length === 0) return empty

  // The latest observation must itself be usable; a stale or missing most-recent
  // spy must not be masked by an older fresh sample.
  const latestObservation = observations[observations.length - 1]
  const latestFreshness = freshnessFor(latestObservation)
  if (latestObservation.total === null || latestFreshness !== "fresh") {
    const status = latestFreshness === "stale" || latestFreshness === "future" ? "stale" : "partial"
    return {
      ...empty,
      endingBattleStatsTotal: latestObservation.total,
      battleStatsEndingCapturedAt: latestObservation.snapshot.capturedAt,
      battleStatsEndingTimestamp: latestObservation.member.battleStatsTimestamp,
      battleStatsStatus: status,
      battleStatsFreshness: status === "stale" ? "stale" : "unknown",
    }
  }

  // Old cached spies at the start of a week are ignored. The first fresh spy
  // captured after the stale period becomes the effective weekly baseline.
  const freshSamples = observations.filter((sample) =>
    sample.total !== null && freshnessFor(sample) === "fresh",
  )
  if (freshSamples.length === 0) return empty
  const baseline = freshSamples[0]
  const ending = freshSamples[freshSamples.length - 1]
  const baselineTotal = baseline.total
  const endingTotal = ending.total
  if (baselineTotal === null || endingTotal === null) return empty
  const details = {
    startingBattleStatsTotal: baselineTotal,
    endingBattleStatsTotal: endingTotal,
    battleStatsBaselineCapturedAt: baseline.snapshot.capturedAt,
    battleStatsEndingCapturedAt: ending.snapshot.capturedAt,
    battleStatsBaselineTimestamp: baseline.member.battleStatsTimestamp,
    battleStatsEndingTimestamp: ending.member.battleStatsTimestamp,
    battleStatsFreshness: "fresh" as const,
  }
  if (
    freshSamples.length < 2 ||
    baseline.snapshot.runId === ending.snapshot.runId ||
    baseline.member.battleStatsTimestamp === ending.member.battleStatsTimestamp
  ) {
    return { ...empty, ...details, battleStatsStatus: "waiting_for_update" }
  }
  if (endingTotal < baselineTotal) {
    return { ...empty, ...details, battleStatsStatus: "anomaly", battleStatsAnomaly: true }
  }
  const gained = endingTotal - baselineTotal
  return {
    battleStatsGained: gained,
    battleStatsChangePercent: baselineTotal > 0 ? gained / baselineTotal * 100 : null,
    ...details,
    battleStatsStatus: "complete",
    battleStatsAnomaly: false,
  }
}

export function rankWeeklyBattleStats<T extends {
  userId: string
  name: string
  battleStatsGained: number | null
  battleStatsChangePercent: number | null
}>(
  members: T[],
  metric: "battleStatsGained" | "battleStatsChangePercent",
): Array<T & { battleStatsRank: number | null }> {
  const valueFor = (member: T) => member[metric]
  const known = members.filter((member) => valueFor(member) !== null)
    .sort((a, b) => Number(valueFor(b)) - Number(valueFor(a)) || a.name.localeCompare(b.name))
  const ranks = new Map<string, number>()
  let priorValue: number | null = null
  let priorRank = 0
  known.forEach((member, index) => {
    const value = Number(valueFor(member))
    const rank = priorValue === value ? priorRank : index + 1
    ranks.set(member.userId, rank)
    priorValue = value
    priorRank = rank
  })
  return members.map((member) => ({ ...member, battleStatsRank: ranks.get(member.userId) ?? null }))
}
