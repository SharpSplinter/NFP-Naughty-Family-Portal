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
  if (String(info.user.id ?? "") !== expectedPlayerId) return "different_player"
  if (String(info.user.faction_id ?? "") !== expectedFactionId) return "different_faction"
  if (info.access.faction !== true) return "missing_faction_access"
  const factionSelections = info.selections.faction
  if (!Array.isArray(factionSelections) || !factionSelections.includes("members")) return "missing_members_selection"
  return "authorized"
}
