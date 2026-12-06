import type { BattleStatsValues } from "./battle-stats-types"

export type TornStatsBattleValues = {
  strength: number
  defense: number
  speed: number
  dexterity: number
  total: number
}

export type TornStatsBattleSnapshot = {
  userId: string
  sourceTimestampSeconds: number | null
  collectionStatus: "available" | "personal_only" | "unavailable" | "error"
} & Partial<TornStatsBattleValues>

export type WeeklyBattleStatsResult = {
  userId: string
  starting: TornStatsBattleValues | null
  ending: TornStatsBattleValues | null
  gained: TornStatsBattleValues | null
  percentageGained: number | null
  sourceStartTimestampSeconds: number | null
  sourceEndTimestampSeconds: number | null
  status: "complete" | "waiting_for_baseline" | "waiting_for_update" | "anomaly" | "incomplete"
}

function validValues(snapshot: TornStatsBattleSnapshot | null | undefined): TornStatsBattleValues | null {
  if (!snapshot || snapshot.collectionStatus !== "available") return null
  const fields = ["strength", "defense", "speed", "dexterity", "total"] as const
  if (!fields.every(field => typeof snapshot[field] === "number" && Number.isFinite(snapshot[field]) && snapshot[field]! >= 0)) return null
  return {
    strength: snapshot.strength!,
    defense: snapshot.defense!,
    speed: snapshot.speed!,
    dexterity: snapshot.dexterity!,
    total: snapshot.total!,
  }
}

export function calculateWeeklyBattleStats(
  userId: string,
  startingSnapshot: TornStatsBattleSnapshot | null | undefined,
  endingSnapshot: TornStatsBattleSnapshot | null | undefined,
): WeeklyBattleStatsResult {
  const starting = validValues(startingSnapshot)
  const ending = validValues(endingSnapshot)
  const sourceStartTimestampSeconds = startingSnapshot?.sourceTimestampSeconds ?? null
  const sourceEndTimestampSeconds = endingSnapshot?.sourceTimestampSeconds ?? null
  if (!starting) {
    return {
      userId, starting: null, ending, gained: null, percentageGained: null,
      sourceStartTimestampSeconds, sourceEndTimestampSeconds,
      status: "waiting_for_baseline",
    }
  }
  if (!ending) {
    return {
      userId, starting, ending: null, gained: null, percentageGained: null,
      sourceStartTimestampSeconds, sourceEndTimestampSeconds,
      status: "waiting_for_update",
    }
  }
  const fields = ["strength", "defense", "speed", "dexterity", "total"] as const
  const deltas = Object.fromEntries(fields.map(field => [field, ending[field] - starting[field]])) as TornStatsBattleValues
  if (fields.some(field => deltas[field] < 0)) {
    return {
      userId, starting, ending, gained: null, percentageGained: null,
      sourceStartTimestampSeconds, sourceEndTimestampSeconds, status: "anomaly",
    }
  }
  return {
    userId,
    starting,
    ending,
    gained: deltas,
    percentageGained: starting.total > 0 ? deltas.total / starting.total * 100 : null,
    sourceStartTimestampSeconds,
    sourceEndTimestampSeconds,
    status: "complete",
  }
}
