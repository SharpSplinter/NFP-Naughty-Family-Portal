export type FactionApiPermissionResult =
  | "authorized"
  | "invalid_response"
  | "different_player"
  | "different_faction"
  | "missing_faction_access"
  | "missing_members_selection"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Validate the caller identity, current faction, and Torn's explicit faction API permission flag. */
export function evaluateFactionApiPermissions(
  payload: unknown,
  expectedPlayerId: string,
  expectedFactionId: string,
): FactionApiPermissionResult {
  if (!isRecord(payload) || !isRecord(payload.info)) return "invalid_response"
  const info = payload.info
  if (!isRecord(info.user) || !isRecord(info.access) || !isRecord(info.selections)) return "invalid_response"
  const playerId = info.user.id
  const factionId = info.user.faction_id
  const validId = (value: unknown) =>
    (typeof value === "number" || typeof value === "string") && /^[1-9]\d*$/.test(String(value))
  if (!validId(playerId) || !validId(factionId) || typeof info.access.faction !== "boolean") return "invalid_response"
  if (String(playerId) !== expectedPlayerId) return "different_player"
  if (String(factionId) !== expectedFactionId) return "different_faction"
  if (info.access.faction !== true) return "missing_faction_access"
  const factionSelections = info.selections.faction
  if (!Array.isArray(factionSelections) || !factionSelections.includes("members")) return "missing_members_selection"
  return "authorized"
}
