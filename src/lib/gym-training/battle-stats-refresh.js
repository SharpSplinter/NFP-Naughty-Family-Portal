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
