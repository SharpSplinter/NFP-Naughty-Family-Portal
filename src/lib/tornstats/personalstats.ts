import {
  decodePersonalStatsResponse,
  PERSONAL_STATS_HISTORICAL_NAMES,
  type PersonalStatsHistoricalName,
} from "../torn/personalstats"
import type { TornStatsPersonalStat } from "./client"

export const TORNSTATS_PERSONAL_STATS_MAX_AGE_SECONDS = 24 * 60 * 60

const displayLabels: Record<PersonalStatsHistoricalName, string> = {
  xantaken: "Xanax Taken",
  lsdtaken: "LSD Taken",
  drugsused: "Drugs Used",
  overdosed: "Overdoses",
  alcoholused: "Alcohol Used",
  boostersused: "Boosters Used",
  energydrinkused: "Energy Drinks Used",
  refills: "Refills",
  statenhancersused: "Stat Enhancers Used",
  networth: "Networth",
  cantaken: "Cannabis Taken",
  exttaken: "Ecstasy Taken",
  kettaken: "Ketamine Taken",
  opitaken: "Opium Taken",
  shrtaken: "Shrooms Taken",
  spetaken: "Speed Taken",
  pcptaken: "PCP Taken",
  victaken: "Vicodin Taken",
}

// The existing four-hour Torn public-stats collector already records the
// 18 drugs/items/refill/networth metrics. These are the additional leaderboard
// fields we need to verify against TornStats' default set or fetch from Torn.
const requiredAliasGroups = [
  ["activityhours", "activitytime", "hoursofactivity"],
  ["activedaysstreak", "consecutivedaysactive", "activedays"],
  ["attackswon"],
  ["defendswon", "defenseswon", "defenceswon"],
  ["respectgained", "respectearned", "attackrespect"],
  ["rankedwarhits", "rankedwarattacks", "rankedhits"],
  ["mugs", "mugged", "attacksmug"],
  ["traveltime", "travelhours", "hourswhiletraveling"],
  ["bloodbags", "bloodbagsused"],
  ["crimes", "criminaloffences"],
  ["organisedcrimes", "organizedcrimes", "ocs"],
  ["busts"],
  ["raceswon", "racewins"],
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function normalizeLabel(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function timestampSeconds(payload: unknown): number | null {
  if (!isRecord(payload)) return null
  const personalstats = isRecord(payload.personalstats) ? payload.personalstats : null
  const candidates = [payload.timestamp, personalstats?.timestamp]
  for (const candidate of candidates) {
    const number = typeof candidate === "string" && /^\d{9,12}$/.test(candidate.trim())
      ? Number(candidate)
      : typeof candidate === "number" ? candidate : NaN
    if (Number.isSafeInteger(number) && number > 0) return number
  }
  return null
}

function toTitleCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b[a-z]/g, character => character.toUpperCase())
}

function flattenNumericStats(
  value: unknown,
  path: string[],
  output: TornStatsPersonalStat[],
  timestamp: number | null,
): void {
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    if (key.toLowerCase() === "timestamp") continue
    if (typeof child === "number" && Number.isFinite(child) && child >= 0) {
      const fullPath = [...path, key].join(".").toLowerCase()
      const specialPathLabels: Record<string, string> = {
        "activity.hours": "Activity Hours",
        "activity.days": "Active Days",
        "activitystreak.days": "Active Days Streak",
        "attacks.won": "Attacks Won",
        "attacks.defends": "Defends Won",
        "attacks.mugged": "Mugs",
        "attacks.respect": "Respect Gained",
        "attacks.ranked_war_hits": "Ranked War Hits",
        "travel.time": "Travel Time",
        "bloodbags.used": "Blood Bags",
        "crimes.total": "Crimes",
        "crimes.organised": "Organised Crimes",
        "crimes.organized": "Organized Crimes",
        "racingrecords.raceswon": "Races Won",
      }
      const label = specialPathLabels[fullPath] ?? toTitleCase(key)
      if (label) output.push({
        label,
        amount: child,
        difference: null,
        source: "torn-api",
        timestampSeconds: timestamp,
      })
      continue
    }
    if (isRecord(child)) flattenNumericStats(child, [...path, key], output, timestamp)
  }
}

/** Parse Torn v2 /user/{id}/personalstats?cat=all public values. */
export function parseTornV2PublicPersonalStats(payload: unknown): {
  timestampSeconds: number | null
  personalStats: TornStatsPersonalStat[]
} {
  const decoded = decodePersonalStatsResponse(payload, { kind: "all" })
  if (decoded.kind !== "current") throw new Error("Torn public personalstats response was not current data.")
  const timestamp = timestampSeconds(payload)
  const byLabel = new Map<string, TornStatsPersonalStat>()
  for (const name of PERSONAL_STATS_HISTORICAL_NAMES) {
    const amount = decoded.metrics[name]
    if (amount === null) continue
    const label = displayLabels[name]
    byLabel.set(normalizeLabel(label), {
      label,
      amount,
      difference: null,
      source: "torn-api",
      timestampSeconds: timestamp,
    })
  }

  const flattened: TornStatsPersonalStat[] = []
  flattenNumericStats(decoded.rawPersonalStats, [], flattened, timestamp)
  for (const stat of flattened) {
    const key = normalizeLabel(stat.label)
    if (!byLabel.has(key)) byLabel.set(key, stat)
  }

  return {
    timestampSeconds: timestamp,
    personalStats: Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label)),
  }
}

export function isPersonalStatsTimestampFresh(
  timestamp: number | null | undefined,
  nowSeconds: number,
  maxAgeSeconds = TORNSTATS_PERSONAL_STATS_MAX_AGE_SECONDS,
): boolean {
  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp <= 0) return false
  const age = nowSeconds - timestamp
  return age >= -300 && age <= maxAgeSeconds
}

export function mergeTornStatsPersonalStats(
  sources: Array<{ personalStats: TornStatsPersonalStat[]; timestampSeconds: number | null }>,
): TornStatsPersonalStat[] {
  const byLabel = new Map<string, TornStatsPersonalStat>()
  for (const source of sources) {
    for (const stat of source.personalStats) {
      const key = normalizeLabel(stat.label)
      const incomingTimestamp = stat.timestampSeconds ?? source.timestampSeconds
      const current = byLabel.get(key)
      const currentTimestamp = current?.timestampSeconds ?? 0
      const next = {
        ...stat,
        timestampSeconds: incomingTimestamp,
      }
      if (!current || (incomingTimestamp ?? 0) >= currentTimestamp) byLabel.set(key, next)
    }
  }
  return Array.from(byLabel.values()).sort((a, b) => a.label.localeCompare(b.label))
}

export function missingRequiredPersonalStatGroups(
  personalStats: TornStatsPersonalStat[],
  nowSeconds: number,
): string[][] {
  const available = new Set(
    personalStats
      .filter(stat => isPersonalStatsTimestampFresh(stat.timestampSeconds, nowSeconds))
      .map(stat => normalizeLabel(stat.label)),
  )
  return requiredAliasGroups
    .filter(group => !group.some(alias => available.has(alias)))
    .map(group => [...group])
}

export function shouldFallbackToTornPersonalStats(
  personalStats: TornStatsPersonalStat[],
  sourceTimestamps: Array<number | null | undefined>,
  nowSeconds: number,
): boolean {
  const hasFreshSource = sourceTimestamps.some(timestamp =>
    isPersonalStatsTimestampFresh(timestamp, nowSeconds),
  )
  return !hasFreshSource || missingRequiredPersonalStatGroups(personalStats, nowSeconds).length > 0
}
