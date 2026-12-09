export type RankedWarSummary = {
  warId: string
  startedAt: number | null
  endedAt: number | null
}

export type RankedWarMemberHit = {
  userId: string
  name: string
  level: number | null
  hits: number
  score: number | null
}

export type RankedWarReport = {
  war: RankedWarSummary
  opponentFactionName: string | null
  members: RankedWarMemberHit[]
}

export type RankedWarMatrixColumn = {
  warId: string
  label: string
  startedAt: number | null
  endedAt: number | null
  opponentFactionName: string | null
}

export type RankedWarMatrixMember = {
  userId: string
  name: string
  level: number | null
  hitsLast5: number
  hitsLast10: number
  hitsLast5KnownWars: number
  hitsLast10KnownWars: number
  hitsByWar: Record<string, number | null>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function positiveInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function nonnegativeInteger(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}

function timestampSeconds(value: unknown): number | null {
  if (isRecord(value)) value = value.timestamp
  return positiveInteger(value)
}

function unwrapRankedWars(payload: unknown): unknown {
  let current = payload
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    if (current.rankedwars !== undefined) current = current.rankedwars
    else if (current.wars !== undefined) current = current.wars
    else if (current.ranked_wars !== undefined) current = current.ranked_wars
    else break
  }
  return current
}

/** Normalize Torn's descending faction ranked-war history into stable war IDs. */
export function parseRankedWarHistory(payload: unknown, limit = 20): RankedWarSummary[] {
  const root = unwrapRankedWars(payload)
  const entries = Array.isArray(root)
    ? root.map((value, index) => [String(index), value] as const)
    : isRecord(root) ? Object.entries(root) : []
  const wars: RankedWarSummary[] = []
  const seen = new Set<string>()
  for (const [key, raw] of entries) {
    if (!isRecord(raw)) continue
    const id = positiveInteger(raw.id ?? raw.war_id ?? raw.ranked_war_id ?? raw.rankedWarId ?? key)
    if (!id) continue
    const warId = String(id)
    if (seen.has(warId)) continue
    seen.add(warId)
    wars.push({
      warId,
      startedAt: timestampSeconds(raw.start ?? raw.started_at ?? raw.startedAt),
      endedAt: timestampSeconds(raw.end ?? raw.ended_at ?? raw.endedAt),
    })
  }
  wars.sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0) || Number(b.warId) - Number(a.warId))
  return wars.slice(0, Math.max(1, Math.min(20, Math.floor(limit))))
}

/**
 * Normalize one ranked-war report. Torn returns its faction members as an
 * object keyed by player ID; arrays are also accepted for forward compatibility.
 */
export function parseRankedWarReport(
  payload: unknown,
  factionId: string,
  war: RankedWarSummary,
): RankedWarReport | null {
  if (!/^\d+$/.test(factionId) || !isRecord(payload)) return null
  const report = isRecord(payload.rankedwarreport)
    ? payload.rankedwarreport
    : isRecord(payload.report) ? payload.report : payload
  const factions = report.factions
  const entries: Array<[string, unknown]> = Array.isArray(factions)
    ? factions.map((value, index) => [String(index), value])
    : isRecord(factions) ? Object.entries(factions) : []
  let own: Record<string, unknown> | null = null
  let opponentFactionName: string | null = null
  for (const [key, value] of entries) {
    if (!isRecord(value)) continue
    const id = String(value.id ?? value.faction_id ?? value.factionId ?? key)
    if (id === factionId) own = value
    else if (typeof value.name === "string") opponentFactionName = value.name
  }
  if (!own) return null
  const rawMembers = own.members
  const memberEntries: Array<[string, unknown]> = Array.isArray(rawMembers)
    ? rawMembers.map((value, index) => [String(index), value])
    : isRecord(rawMembers) ? Object.entries(rawMembers) : []
  const members: RankedWarMemberHit[] = []
  const seen = new Set<string>()
  for (const [key, value] of memberEntries) {
    if (!isRecord(value)) continue
    const userId = String(positiveInteger(value.id ?? value.user_id ?? value.userId ?? key) ?? "")
    if (!userId || seen.has(userId)) continue
    const attacksRaw = value.attacks ?? value.hits ?? value.attack_count
    const hits = Array.isArray(attacksRaw)
      ? attacksRaw.length
      : nonnegativeInteger(attacksRaw)
    if (hits === null) continue
    seen.add(userId)
    members.push({
      userId,
      name: typeof value.name === "string" && value.name.trim()
        ? value.name.trim()
        : typeof value.username === "string" && value.username.trim()
          ? value.username.trim()
          : `Player #${userId}`,
      level: nonnegativeInteger(value.level),
      hits,
      score: nonnegativeInteger(value.score),
    })
  }
  return { war, opponentFactionName, members }
}

export function buildRankedWarMatrix(reports: RankedWarReport[]): {
  wars: RankedWarMatrixColumn[]
  members: RankedWarMatrixMember[]
} {
  const normalized = reports.slice(0, 20)
  const wars: RankedWarMatrixColumn[] = normalized.map(report => ({
    warId: report.war.warId,
    label: report.opponentFactionName
      ? `${report.opponentFactionName} · #${report.war.warId}`
      : `War #${report.war.warId}`,
    startedAt: report.war.startedAt,
    endedAt: report.war.endedAt,
    opponentFactionName: report.opponentFactionName,
  }))
  const byUser = new Map<string, { name: string; level: number | null; hits: Record<string, number | null> }>()
  for (const report of normalized) {
    for (const member of report.members) {
      let entry = byUser.get(member.userId)
      if (!entry) {
        entry = { name: member.name, level: member.level, hits: {} }
        byUser.set(member.userId, entry)
      }
      if (!entry.name || entry.name.startsWith("Player #")) entry.name = member.name
      if (entry.level === null) entry.level = member.level
      entry.hits[report.war.warId] = member.hits
    }
  }
  const members: RankedWarMatrixMember[] = Array.from(byUser, ([userId, entry]) => {
    const last5 = normalized.slice(0, 5)
    const last10 = normalized.slice(0, 10)
    const known5 = last5.map(report => entry.hits[report.war.warId]).filter((hits): hits is number => typeof hits === "number")
    const known10 = last10.map(report => entry.hits[report.war.warId]).filter((hits): hits is number => typeof hits === "number")
    return {
      userId,
      name: entry.name,
      level: entry.level,
      hitsLast5: known5.reduce((sum, hits) => sum + hits, 0),
      hitsLast10: known10.reduce((sum, hits) => sum + hits, 0),
      hitsLast5KnownWars: known5.length,
      hitsLast10KnownWars: known10.length,
      hitsByWar: Object.fromEntries(wars.map(war => [war.warId, entry.hits[war.warId] ?? null])),
    }
  }).sort((a, b) => b.hitsLast10 - a.hitsLast10 || b.hitsLast5 - a.hitsLast5 || a.name.localeCompare(b.name))
  return { wars, members }
}
