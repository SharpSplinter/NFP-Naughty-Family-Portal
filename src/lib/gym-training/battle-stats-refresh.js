/** @typedef {"strength" | "defense" | "speed" | "dexterity"} UserBattleStatKey */
/** @typedef {Record<UserBattleStatKey, number>} UserBattleStats */

/** @type {readonly UserBattleStatKey[]} */
export const USER_BATTLE_STAT_KEYS = ["strength", "defense", "speed", "dexterity"]

/** @param {unknown} value @returns {number | null} */
function finiteStat(value) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/** @param {unknown} payload @returns {UserBattleStats | null} */
export function parseTornUserBattleStats(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const root = /** @type {Record<string, unknown>} */ (payload)
  const stats = root.battlestats && typeof root.battlestats === "object" && !Array.isArray(root.battlestats)
    ? /** @type {Record<string, unknown>} */ (root.battlestats) : root
  const values = USER_BATTLE_STAT_KEYS.map((key) => {
    const entry = stats[key]
    const raw = entry && typeof entry === "object" && !Array.isArray(entry) ? /** @type {Record<string, unknown>} */ (entry).value : entry
    return finiteStat(raw)
  })
  if (values.some((value) => value === null)) return null
  return /** @type {UserBattleStats} */ (Object.fromEntries(USER_BATTLE_STAT_KEYS.map((key, index) => [key, values[index]])))
}

/** @param {unknown} record @returns {Partial<UserBattleStats>} */
function gymLogStatAfter(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return {}
  const root = /** @type {Record<string, unknown>} */ (record)
  const data = root.data && typeof root.data === "object" && !Array.isArray(root.data)
    ? /** @type {Record<string, unknown>} */ (root.data) : root
  /** @type {Partial<UserBattleStats>} */
  const result = {}
  for (const key of USER_BATTLE_STAT_KEYS) {
    const value = finiteStat(data[`${key}_after`] ?? (data.stat === key ? data.statAfter ?? data.stat_after : undefined))
    if (value !== null) result[key] = value
  }
  return result
}

/** @param {UserBattleStats} current @param {unknown[]} logs @returns {boolean} */
export function hasBattleStatsChangedSinceLatestGymLogs(current, logs) {
  /** @type {Partial<UserBattleStats>} */
  const latest = {}
  for (const raw of logs) {
    let record = raw
    if (typeof raw === "string") { try { record = JSON.parse(raw) } catch { continue } }
    const after = gymLogStatAfter(record)
    for (const key of USER_BATTLE_STAT_KEYS) if (latest[key] === undefined && after[key] !== undefined) latest[key] = after[key]
    if (USER_BATTLE_STAT_KEYS.every((key) => latest[key] !== undefined)) break
  }
  return USER_BATTLE_STAT_KEYS.some((key) => latest[key] !== undefined && Math.abs(current[key] - /** @type {number} */ (latest[key])) > 0.0001)
}

/** @param {number} latestEventTimestamp @param {number} [nowTimestamp] @returns {string} */
export function buildIncrementalGymLogUrl(latestEventTimestamp, nowTimestamp = Math.floor(Date.now() / 1000)) {
  const from = Math.max(0, Math.floor(latestEventTimestamp) - 1)
  const to = Math.max(from + 1, Math.floor(nowTimestamp))
  const url = new URL("https://api.torn.com/v2/user/log")
  url.searchParams.set("from", String(from))
  url.searchParams.set("to", String(to))
  url.searchParams.set("limit", "100")
  url.searchParams.set("sort", "desc")
  return url.toString()
}
