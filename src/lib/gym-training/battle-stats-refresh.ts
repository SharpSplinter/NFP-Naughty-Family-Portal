export const USER_BATTLE_STAT_KEYS = ["strength", "defense", "speed", "dexterity"] as const
export type UserBattleStatKey = typeof USER_BATTLE_STAT_KEYS[number]
export type UserBattleStats = Record<UserBattleStatKey, number>
function finiteStat(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}
export function parseTornUserBattleStats(payload: unknown): UserBattleStats | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const root = payload as Record<string, unknown>
  const stats = root.battlestats && typeof root.battlestats === "object" && !Array.isArray(root.battlestats) ? root.battlestats as Record<string, unknown> : root
  const values = USER_BATTLE_STAT_KEYS.map((key) => {
    const entry = stats[key]
    const raw = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>).value : entry
    return finiteStat(raw)
  })
  if (values.some((value) => value === null)) return null
  return Object.fromEntries(USER_BATTLE_STAT_KEYS.map((key, index) => [key, values[index]])) as UserBattleStats
}
function gymLogStatAfter(record: unknown): Partial<UserBattleStats> {
  if (!record || typeof record !== "object" || Array.isArray(record)) return {}
  const root = record as Record<string, unknown>
  const data = root.data && typeof root.data === "object" && !Array.isArray(root.data) ? root.data as Record<string, unknown> : root
  const result: Partial<UserBattleStats> = {}
  for (const key of USER_BATTLE_STAT_KEYS) {
    const value = finiteStat(data[`${key}_after`] ?? (data.stat === key ? data.statAfter ?? data.stat_after : undefined))
    if (value !== null) result[key] = value
  }
  return result
}
export function hasBattleStatsChangedSinceLatestGymLogs(current: UserBattleStats, logs: unknown[]): boolean {
  const latest: Partial<UserBattleStats> = {}
  for (const raw of logs) {
    let record: unknown = raw
    if (typeof raw === "string") { try { record = JSON.parse(raw) } catch { continue } }
    const after = gymLogStatAfter(record)
    for (const key of USER_BATTLE_STAT_KEYS) if (latest[key] === undefined && after[key] !== undefined) latest[key] = after[key]
    if (USER_BATTLE_STAT_KEYS.every((key) => latest[key] !== undefined)) break
  }
  return USER_BATTLE_STAT_KEYS.some((key) => latest[key] !== undefined && Math.abs(current[key] - (latest[key] as number)) > 0.0001)
}
export function buildIncrementalGymLogUrl(latestEventTimestamp: number, nowTimestamp = Math.floor(Date.now() / 1000)): string {
  const from = Math.max(0, Math.floor(latestEventTimestamp) - 1)
  const to = Math.max(from + 1, Math.floor(nowTimestamp))
  const url = new URL("https://api.torn.com/v2/user/log")
  url.searchParams.set("from", String(from)); url.searchParams.set("to", String(to))
  url.searchParams.set("limit", "100"); url.searchParams.set("sort", "desc")
  return url.toString()
}
