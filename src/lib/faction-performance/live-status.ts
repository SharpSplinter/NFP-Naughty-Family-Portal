import type { FactionRosterMember } from "./collector"

export const FACTION_LIVE_STATUS_REFRESH_INTERVAL_MS = 5 * 60 * 1000
export const FACTION_LIVE_STATUS_STALE_AFTER_MS = 10 * 60 * 1000

export type FactionLiveStatusFreshness = "fresh" | "stale" | "unavailable"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function nullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null
}

/** A live-status poll may claim a refresh only once every five minutes per faction. */
export function shouldRefreshFactionLiveStatus(lastAttemptAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!lastAttemptAt) return true
  const lastAttemptMs = Date.parse(lastAttemptAt)
  return !Number.isFinite(lastAttemptMs) || lastAttemptMs > nowMs || nowMs - lastAttemptMs >= FACTION_LIVE_STATUS_REFRESH_INTERVAL_MS
}

/** Missing or invalid captures are unavailable; captures older than ten minutes are stale. */
export function getFactionLiveStatusFreshness(capturedAt: string | null | undefined, nowMs = Date.now()): FactionLiveStatusFreshness {
  if (!capturedAt) return "unavailable"
  const capturedMs = Date.parse(capturedAt)
  if (!Number.isFinite(capturedMs) || capturedMs > nowMs) return "stale"
  return nowMs - capturedMs <= FACTION_LIVE_STATUS_STALE_AFTER_MS ? "fresh" : "stale"
}

export function getFactionLiveStatusAgeSeconds(capturedAt: string | null | undefined, nowMs = Date.now()): number | null {
  if (!capturedAt) return null
  const capturedMs = Date.parse(capturedAt)
  if (!Number.isFinite(capturedMs) || capturedMs > nowMs) return null
  return Math.floor((nowMs - capturedMs) / 1000)
}

/** Decode only the allowlisted, normalized public roster fields persisted by this Worker. */
export function parseStoredFactionLiveStatusMembers(value: unknown): FactionRosterMember[] {
  if (!Array.isArray(value)) return []
  const members: FactionRosterMember[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const userId = String(raw.userId ?? "")
    if (!/^[1-9][0-9]*$/.test(userId) || !Number.isSafeInteger(Number(userId)) || seen.has(userId)) continue
    seen.add(userId)
    const action = raw.lastActionStatus
    const revive = raw.reviveSetting
    members.push({
      userId,
      name: nullableString(raw.name),
      position: nullableString(raw.position),
      level: nullableNumber(raw.level),
      daysInFaction: nullableNumber(raw.daysInFaction),
      lastActionStatus: action === "Online" || action === "Idle" || action === "Offline" ? action : null,
      lastActionTimestamp: typeof raw.lastActionTimestamp === "number" && Number.isSafeInteger(raw.lastActionTimestamp) && raw.lastActionTimestamp > 0 ? raw.lastActionTimestamp : null,
      lastActionRelative: nullableString(raw.lastActionRelative),
      statusDescription: nullableString(raw.statusDescription),
      statusDetails: nullableString(raw.statusDetails),
      statusState: nullableString(raw.statusState),
      statusUntil: nullableString(raw.statusUntil),
      statusColor: nullableString(raw.statusColor),
      isRevivable: nullableBoolean(raw.isRevivable),
      reviveSetting: revive === "Everyone" || revive === "Friends & faction" || revive === "No one" ? revive : "Unknown",
      isOnWall: nullableBoolean(raw.isOnWall),
      isInOc: nullableBoolean(raw.isInOc),
      hasEarlyDischarge: nullableBoolean(raw.hasEarlyDischarge),
    })
  }
  return members
}
