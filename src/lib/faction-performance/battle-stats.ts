export type BattleStatsValues = {
  strength: number
  defense: number
  speed: number
  dexterity: number
  total: number
}

export type BattleStatsSnapshot = {
  userId: string
  sourceTimestampSeconds: number | null
  collectionStatus: "available" | "stale" | "future" | "unavailable" | "error"
} & Partial<BattleStatsValues>

export type WeeklyBattleStatsResult = {
  userId: string
  starting: BattleStatsValues | null
  ending: BattleStatsValues | null
  gained: BattleStatsValues | null
  percentageGained: number | null
  sourceStartTimestampSeconds: number | null
  sourceEndTimestampSeconds: number | null
  status: "complete" | "waiting_for_baseline" | "waiting_for_update" | "anomaly" | "incomplete"
}

function validValues(snapshot: BattleStatsSnapshot | null | undefined): BattleStatsValues | null {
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
  startingSnapshot: BattleStatsSnapshot | null | undefined,
  endingSnapshot: BattleStatsSnapshot | null | undefined,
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
  const deltas = Object.fromEntries(fields.map(field => [field, ending[field] - starting[field]])) as BattleStatsValues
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

export type RankedBattleStatsMember = WeeklyBattleStatsResult & {
  name: string
  position: string | null
  currentRank: number | null
  previousRank: number | null
}

export function rankBattleStatsMembers(
  members: Array<WeeklyBattleStatsResult & { name: string; position: string | null }>,
  metric: "totalGained" | "percentageGained",
): RankedBattleStatsMember[] {
  const valueFor = (member: WeeklyBattleStatsResult) => metric === "totalGained"
    ? member.gained?.total ?? null
    : member.percentageGained
  const sorted = members.filter(member => valueFor(member) !== null)
    .sort((a, b) => Number(valueFor(b)) - Number(valueFor(a)) || a.name.localeCompare(b.name))
  const ranks = new Map<string, number>()
  let previousValue: number | null = null
  let previousRank = 0
  sorted.forEach((member, index) => {
    const value = Number(valueFor(member))
    const rank = previousValue === value ? previousRank : index + 1
    ranks.set(member.userId, rank)
    previousValue = value
    previousRank = rank
  })
  return members.map(member => ({
    ...member,
    currentRank: ranks.get(member.userId) ?? null,
    previousRank: null,
  })).sort((a, b) => {
    if (a.currentRank === null && b.currentRank === null) return a.name.localeCompare(b.name)
    if (a.currentRank === null) return 1
    if (b.currentRank === null) return -1
    return a.currentRank - b.currentRank || a.name.localeCompare(b.name)
  })
}
